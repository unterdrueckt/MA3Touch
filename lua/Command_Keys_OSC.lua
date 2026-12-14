local socket = require("socket")
local udp = socket.udp()
-- Set this to the IP and Port your Node.js MA3 bridge is listening on (inPort)
udp:setpeername("127.0.0.1", 9001)

local special_exec_nums = { 1, 2, 3, 4, 5 }
local prev_special = {}

-- Helper to pad strings to multiples of 4 bytes (required by OSC spec)
local function align(str)
    local pad = 4 - (#str % 4)
    return str .. string.rep("\0", pad)
end

-- Automatically builds the Quickeys in the background so you don't have to
local function setup_osc_quickeys()
    local keys_to_make = {
        "STORE", "CLEAR", "ESC", "PLEASE", "AT", "THRU", "FIXTURE", "GROUP",
        "UPDATE", "RECORD", "DELETE", "COPY", "MOVE", "ASSIGN", "FULL"
    }

    local start_pool_id = 900

    for i, keyName in ipairs(keys_to_make) do
        local qk_id = start_pool_id + i
        local qk_name = "OSC_" .. keyName

        CmdIndirect('Store Quickey ' .. qk_id .. ' /nc')
        CmdIndirect('Set Quickey ' .. qk_id .. ' Property "Name" "' .. qk_name .. '"')
        CmdIndirect('Set Quickey ' .. qk_id .. ' Property "Code" "' .. keyName .. '"')
    end
end

-- Pack an OSC message with a single Integer argument
local function sendIntOSC_Silent(path, val)
    local address = align(path)
    local typeTag = align(",i")

    local v = math.floor(val + 0.5)
    local b1 = math.floor(v / 16777216) % 256
    local b2 = math.floor(v / 65536) % 256
    local b3 = math.floor(v / 256) % 256
    local b4 = v % 256
    local arg = string.char(b1, b2, b3, b4)

    local packet = address .. typeTag .. arg
    udp:send(packet)
end

-- Pack an OSC message with a single String argument
local function sendStringOSC_Silent(path, val)
    local address = align(path)
    local typeTag = align(",s")
    local arg = align(tostring(val or ""))

    local packet = address .. typeTag .. arg
    udp:send(packet)
end

local function sendKeyOSC(key, value)
    local state = value == 1 and "T,1" or "F,0"
    sendStringOSC_Silent("/ma3/key/" .. key, state)
end

local function sendIntOSC(path, val)
    sendIntOSC_Silent(path, val)
end

-- Safe property reader for MA3 handles
local function readProp(obj, prop)
    if not obj then return nil end
    local ok, val = pcall(function() return obj[prop] end)
    if ok and val ~= nil then return val end
    if obj.Get then
        local ok2, val2 = pcall(function() return obj:Get(prop) end)
        if ok2 and val2 ~= nil then return val2 end
    end
    return nil
end

-- Resolve SpecialExecutor handle via UserProfile tree first, fallback to ObjectList
local function getSpecialExecutor(profile, num)
    if profile then
        local seContainer = profile.SpecialExecutors or profile[9]
        if seContainer and seContainer[num] then
            return seContainer[num]
        end
    end
    local list = ObjectList("SpecialExecutor " .. tostring(num))
    return list and list[1] or nil
end

-- Extract a clean display name for the assigned object
local function getAssignedName(assigned)
    if not assigned then return "" end
    local name = readProp(assigned, "Name") or ""
    local parent = assigned.Parent and assigned:Parent() or nil
    if parent then
        local parentName = readProp(parent, "Name") or ""
        if (name == "Master" or name == "XFadeA" or name == "XFadeB") and parentName ~= "" then
            return parentName .. " " .. name
        end
    end
    return name
end

-- Read Width (1..5) and Height (1..4) of an executor (supports multi-row/multi-column handles)
local function getExecSpan(exec)
    if not exec then return 1, 1 end
    local w = tonumber(readProp(exec, "Width"))
    local h = tonumber(readProp(exec, "Height"))
    local cfg = readProp(exec, "Config")
    if (not w or w < 1) and cfg then
        w = tonumber(readProp(cfg, "Width"))
    end
    if (not h or h < 1) and cfg then
        h = tonumber(readProp(cfg, "Height"))
    end
    return (w and w >= 1) and w or 1, (h and h >= 1) and h or 1
end

-- Read per-slot Key, Fader, and Encoder assignments for a specific row/col of an executor
local function getSlotAssignments(baseExec, rowExec, baseRow, baseCol, targetRow, targetCol, width)
    if not baseExec then return "Empty", "", "" end
    local rOffset = targetRow - baseRow + 1 -- 1..4 (1 = bottom row of this handle)
    local cOffset = targetCol - baseCol + 1 -- 1..5
    local slotIdx = ((rOffset - 1) * width) + cOffset

    local key, fader, encoder = nil, nil, nil

    -- 1. If rowExec is a distinct sub-handle for this row, check its properties
    if rowExec and rowExec ~= baseExec then
        key = readProp(rowExec, "Key")
        fader = readProp(rowExec, "Fader")
        encoder = readProp(rowExec, "Encoder")
    end

    -- 2. Check baseExec.Config children (where multi-row ExecConfig slot assignments live)
    local cfg = readProp(baseExec, "Config")
    if cfg then
        local slotObj = nil
        local rowChild = cfg[rOffset]
        if rowChild then
            if rowChild[cOffset] then
                slotObj = rowChild[cOffset]
            elseif width == 1 then
                slotObj = rowChild
            end
        end
        if not slotObj and cfg[slotIdx] then
            slotObj = cfg[slotIdx]
        end

        if slotObj then
            if key == nil then key = readProp(slotObj, "Key") end
            if fader == nil or fader == "" then fader = readProp(slotObj, "Fader") end
            if encoder == nil or encoder == "" then encoder = readProp(slotObj, "Encoder") end
        end
    end

    -- 3. Check if baseExec itself has child slot handles
    if baseExec[slotIdx] then
        local childSlot = baseExec[slotIdx]
        if key == nil then key = readProp(childSlot, "Key") end
        if fader == nil or fader == "" then fader = readProp(childSlot, "Fader") end
        if encoder == nil or encoder == "" then encoder = readProp(childSlot, "Encoder") end
    end

    -- 4. Fallback to baseExec properties only on the base slot (rOffset == 1, cOffset == 1)
    if rOffset == 1 and cOffset == 1 then
        if key == nil then key = readProp(baseExec, "Key") end
        if fader == nil or fader == "" then fader = readProp(baseExec, "Fader") end
        if encoder == nil or encoder == "" then encoder = readProp(baseExec, "Encoder") end
    end

    return key or "", fader or "", encoder or ""
end

-- Dynamically read fader token or Master NormedValue (supports multi-row child handles)
local function getExecValue(exec, rowExec, slotFader, slotEncoder)
    if not exec then return 0 end
    local assigned = exec.Object

    -- 1. If a Master object is assigned (Grand, Selected, Speed, Playback), read NormedValue (0..100%)
    if assigned and assigned.NormedValue ~= nil then
        local normed = tonumber(assigned.NormedValue)
        if not normed and Enums and Enums.Roles then
            normed = tonumber(assigned:Get("NormedValue", Enums.Roles.Display))
        end
        if normed then
            return normed
        end
    end

    -- 2. Determine configured Fader/Encoder token for this slot, then fallback to base executor
    local faderToken = nil
    if slotFader and slotFader ~= "" and slotFader ~= "Empty" then
        faderToken = string.sub(slotFader, 1, 5) == "Fader" and slotFader or ("Fader" .. slotFader)
    elseif slotEncoder and slotEncoder ~= "" and slotEncoder ~= "Empty" then
        if string.sub(slotEncoder, 1, 5) == "Fader" then
            faderToken = slotEncoder
        end
    end

    if not faderToken then
        local baseFader = readProp(exec, "Fader")
        local baseEncoder = readProp(exec, "Encoder")
        if baseFader and baseFader ~= "" and baseFader ~= "Empty" then
            faderToken = string.sub(baseFader, 1, 5) == "Fader" and baseFader or ("Fader" .. baseFader)
        elseif baseEncoder and baseEncoder ~= "" and string.sub(baseEncoder, 1, 5) == "Fader" then
            faderToken = baseEncoder
        end
    end

    local val = nil

    -- 3. Try reading from the specific row handle (if distinct from base)
    if rowExec and rowExec ~= exec and rowExec.GetFader then
        if faderToken then
            val = rowExec:GetFader({ token = faderToken })
        end
        if not val or val == 0 then
            val = rowExec:GetFader({})
        end
    end

    -- 4. Try reading from the base executor handle
    if (not val or val == 0) and exec.GetFader then
        if faderToken then
            val = exec:GetFader({ token = faderToken })
        end
        if not val or val == 0 then
            val = exec:GetFader({})
        end
    end

    -- 5. Fallback: Query GetFader directly on the assigned target object (Sequence, Group, Master)
    if (not val or val == 0) and assigned and assigned.GetFader then
        if faderToken then
            val = assigned:GetFader({ token = faderToken })
        end
        if not val or val == 0 then
            val = assigned:GetFader({})
        end
    end

    return val or 0
end

local function loop()
    local prev_keys = {}
    local prev_page = -1
    local prev_faders = {}
    local prev_leds = {}
    local prev_exec_keys = {}
    local prev_selectable = {}
    local ticks = 300

    -- The exact 32 executors on your X-Touch left side
    local exec_list = {
        101, 102, 103, 104, 105, 106, 107, 108,
        201, 202, 203, 204, 205, 206, 207, 208,
        301, 302, 303, 304, 305, 306, 307, 308,
        401, 402, 403, 404, 405, 406, 407, 408
    }

    while GetVar(UserVars(), "OSC_BROADCASTER_RUNNING") == "1" do
        local profile = CurrentProfile()
        local cmd = CmdObj()
        local cmd_text = cmd.cmdtext or ""

        local pageObj = CurrentExecPage()
        local current_page = pageObj and pageObj.no or 1
        local page_changed = (current_page ~= prev_page)

        ticks = ticks + 1
        local full_refresh = (ticks >= 300) or page_changed
        if full_refresh then ticks = 0 end

        -- ==========================================
        -- 1. PAGE SYNC
        -- ==========================================
        if page_changed or full_refresh then
            sendIntOSC("/ma3/page", current_page)
            prev_page = current_page
        end

        -- ==========================================
        -- 2. COMMAND KEYS & CLEAR FLAG
        -- ==========================================
        local current_keys = {
            highlight = profile.Highlight and 1 or 0,
            solo      = profile.Solo and 1 or 0,
            freeze    = profile.Freeze and 1 or 0,
            blind     = profile.Blind and 1 or 0,
            esc       = (#cmd_text > 0) and 1 or 0,
            clear     = (SelectionCount() > 0 or string.len(cmd_text) > 0) and 1 or 0
        }

        for key, value in pairs(current_keys) do
            if full_refresh or prev_keys[key] ~= value then
                sendKeyOSC(key, value)
                prev_keys[key] = value
            end
        end

        -- ==========================================
        -- 2b. SPECIAL EXECUTORS (1, 2, 3, 4, 5) - Name, Value & Text
        -- ==========================================
        for _, num in ipairs(special_exec_nums) do
            local special = getSpecialExecutor(profile, num)

            if special then
                local assigned = special.Object
                local name = getAssignedName(assigned)
                local value = assigned and math.floor(getExecValue(special) + 0.5) or 0
                local text = (assigned and special.GetFaderText and special:GetFaderText({})) or tostring(value)

                if full_refresh
                    or not prev_special[num]
                    or prev_special[num].name ~= name
                    or prev_special[num].value ~= value
                    or prev_special[num].text ~= text
                then
                    sendStringOSC_Silent("/ma3/special/" .. num .. "/name", name)
                    sendIntOSC("/ma3/special/" .. num .. "/value", value)
                    sendStringOSC_Silent("/ma3/special/" .. num .. "/text", text)

                    prev_special[num] = { name = name, value = value, text = text }
                end
            end
        end

        -- ==========================================
        -- 3. EXECUTOR FADERS, KNOBS & PER-SLOT BUTTON LEDS
        -- ==========================================
        local raw_execs = {}
        local resolved_info = {}

        -- First pass: resolve multi-row (Height 1..4) and multi-column (Width 1..5) spans
        for _, execNum in ipairs(exec_list) do
            local rawExec = GetExecutor(execNum)
            raw_execs[execNum] = rawExec

            if rawExec ~= nil and rawExec.Object ~= nil then
                local baseRow = math.floor(execNum / 100) -- 1..4
                local baseCol = execNum % 100             -- 1..8
                local w, h = getExecSpan(rawExec)

                for r = baseRow, math.min(4, baseRow + h - 1) do
                    for c = baseCol, math.min(8, baseCol + w - 1) do
                        local coveredExecNum = (r * 100) + c
                        resolved_info[coveredExecNum] = {
                            baseExec = rawExec,
                            baseRow = baseRow,
                            baseCol = baseCol,
                            width = w,
                            height = h
                        }
                    end
                end
            end
        end

        -- Second pass: broadcast per-slot LEDs, Key types, Selectable flags, and Fader/Knob values
        for _, execNum in ipairs(exec_list) do
            local rowExec = raw_execs[execNum]
            local info = resolved_info[execNum]
            local exec = info and info.baseExec or rowExec
            local isPopulated = (exec ~= nil and exec.Object ~= nil)

            local targetRow = math.floor(execNum / 100)
            local targetCol = execNum % 100

            local slotKey, slotFader, slotEncoder = "Empty", "", ""
            local isOn = false
            local objClass = ""

            if isPopulated then
                local baseRow = info and info.baseRow or targetRow
                local baseCol = info and info.baseCol or targetCol
                local width = info and info.width or 1

                slotKey, slotFader, slotEncoder = getSlotAssignments(
                    exec, rowExec, baseRow, baseCol, targetRow, targetCol, width
                )

                objClass = (exec.Object.GetClass and exec.Object:GetClass()) or readProp(exec.Object, "Class") or ""

                if exec.Object.HasActivePlayback and exec.Object:HasActivePlayback() then
                    isOn = true
                elseif exec.Object.IsRunningPlayback and exec.Object:IsRunningPlayback() then
                    isOn = true
                end
            end

            -- Per-Slot Button LED Logic:
            -- If button Key is Empty ("", "Empty", "None") -> 0 (Off)
            -- If Sequence (or playback) -> 2 (Blink) when running, 1 (Solid) when off
            -- If Group Master / other object with non-empty Key -> 1 (Solid)
            local isEmptyKey = (slotKey == "" or slotKey == "Empty" or slotKey == "None")
            local ledState = 0

            if isPopulated and not isEmptyKey then
                if objClass == "Sequence" then
                    ledState = isOn and 2 or 1
                else
                    ledState = isOn and 2 or 1
                end
            end

            if full_refresh or prev_leds[execNum] ~= ledState then
                sendIntOSC("/ma3/exec/led/" .. execNum, ledState)
                prev_leds[execNum] = ledState
            end

            -- Broadcast the button's Key assignment ("Black", "Flash", "Go+", "Off", "Empty", etc.)
            local normalizedKey = isEmptyKey and "Empty" or slotKey
            if full_refresh or prev_exec_keys[execNum] ~= normalizedKey then
                sendStringOSC_Silent("/ma3/exec/key/" .. execNum, normalizedKey)
                prev_exec_keys[execNum] = normalizedKey
            end

            -- Broadcast whether this Fader row (#201-#208) can be selected without "Illegal object" error
            if execNum >= 201 and execNum <= 208 then
                local canSelect = (isPopulated and (objClass == "Sequence" or objClass == "Timecode" or objClass == "Timer")) and 1 or 0
                if full_refresh or prev_selectable[execNum] ~= canSelect then
                    sendIntOSC("/ma3/exec/selectable/" .. execNum, canSelect)
                    prev_selectable[execNum] = canSelect
                end
            end

            -- Fader (#201-#208) and Encoder Knob (#401-#408) values
            if (execNum >= 201 and execNum <= 208) or (execNum >= 401 and execNum <= 408) then
                local faderVal = isPopulated and math.floor(getExecValue(exec, rowExec, slotFader, slotEncoder) + 0.5) or 0
                if full_refresh or prev_faders[execNum] ~= faderVal then
                    sendIntOSC("/ma3/exec/fader/" .. execNum, faderVal)
                    prev_faders[execNum] = faderVal
                end
            end
        end

        coroutine.yield(0.1)
    end
end

local function main(display_handle, argument)
    local vars = UserVars()
    local current = GetVar(vars, "OSC_BROADCASTER_RUNNING")

    if current == "1" then
        SetVar(vars, "OSC_BROADCASTER_RUNNING", "0")
        Printf("Command Key OSC Broadcaster: STOPPING")
    else
        SetVar(vars, "OSC_BROADCASTER_RUNNING", "1")
        local profile = CurrentProfile()

        setup_osc_quickeys()

        for _, num in ipairs(special_exec_nums) do
            local special = getSpecialExecutor(profile, num)
            if special then
                local assigned = special.Object
                local name = getAssignedName(assigned)
                local value = assigned and math.floor(getExecValue(special) + 0.5) or 0
                Printf("Special Executor %d: Name='%s', Value=%d", num, name, value)
            end
        end

        Printf("Command Key OSC Broadcaster: STARTED")
        loop()
        Printf("Command Key OSC Broadcaster: STOPPED")
    end
end

return main