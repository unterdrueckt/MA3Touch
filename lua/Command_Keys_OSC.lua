local socket = require("socket")
local udp = socket.udp()
-- Set this to the IP and Port your Node.js MA3 bridge is listening on (inPort)
udp:setpeername("127.0.0.1", 9001)

-- local oscEntry = 2

-- local function sendKeyOSC(key, value)
--     local state = value == 1 and "T,1" or "F,0"
--     CmdIndirect('SendOSC ' .. oscEntry .. ' "/ma3/key/' .. key .. ',' .. state .. '"')
-- end

-- local function sendIntOSC(path, val)
--     CmdIndirect(string.format('SendOSC %d "%s,i,%d"', oscEntry, path, math.floor(val + 0.5)))
-- end

-- Helper to pad strings to multiples of 4 bytes (required by OSC spec)
local function align(str)
    local pad = 4 - (#str % 4)
    return str .. string.rep("\0", pad)
end

-- Pack an OSC message with a single Integer argument
local function sendIntOSC_Silent(path, val)
    local address = align(path)
    local typeTag = align(",i")
    
    -- Pack the integer as a 32-bit big-endian binary string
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
    local arg = align(val)
    
    local packet = address .. typeTag .. arg
    udp:send(packet)
end

-- Update your original functions to use the silent UDP senders:
local function sendKeyOSC(key, value)
    local state = value == 1 and "T,1" or "F,0"
    -- Sending to your bridge node
    sendStringOSC_Silent("/ma3/key/" .. key, state)
end

local function sendIntOSC(path, val)
    sendIntOSC_Silent(path, val)
end


-- Dynamically read whatever fader token is assigned to the executor (Master, Speed, Rate, etc.)
local function getExecValue(exec)
    if not exec then return 0 end
    local faderType = (exec.Fader and exec.Fader ~= "") and exec.Fader or "FaderMaster"
    local val = exec:GetFader({ token = faderType, faderDisabled = false })
    if not val then
        val = exec:GetFader({ token = "FaderMaster", faderDisabled = false }) or 0
    end
    return val
end

local function loop()
    local prev_keys = {}
    local prev_page = -1
    local prev_faders = {}
    local prev_leds = {}
    local ticks = 300

    -- The exact 32 executors on your X-Touch left side
    local exec_list = {
        101,102,103,104,105,106,107,108,
        201,202,203,204,205,206,207,208,
        301,302,303,304,305,306,307,308,
        401,402,403,404,405,406,407,408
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
        -- 3. EXECUTOR FADERS, KNOBS & BUTTON LEDS
        -- ==========================================
        for _, execNum in ipairs(exec_list) do
            local exec = GetExecutor(execNum)
            local isPopulated = (exec ~= nil and exec.Object ~= nil)
            local isOn = (isPopulated and exec.Object.IsRunningPlayback and exec.Object:IsRunningPlayback()) and true or false

            -- LED State: 0 = Empty (Off), 1 = Populated & Off (Solid), 2 = Active Running (Blink)
            local ledState = 0
            if isPopulated then
                ledState = isOn and 2 or 1
            end

            if full_refresh or prev_leds[execNum] ~= ledState then
                sendIntOSC("/ma3/exec/led/" .. execNum, ledState)
                prev_leds[execNum] = ledState
            end

            -- Fader (#201-#208) and Encoder Knob (#401-#408) values
            if (execNum >= 201 and execNum <= 208) or (execNum >= 401 and execNum <= 408) then
                local faderVal = isPopulated and math.floor(getExecValue(exec) + 0.5) or 0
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
        Printf("Command Key OSC Broadcaster: STARTED")
        loop()
        Printf("Command Key OSC Broadcaster: STOPPED")
    end
end

return main