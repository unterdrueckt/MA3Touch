// @ts-check

const { Client, Server } = require("node-osc");
const EventEmitter = require("events");

/**
 * grandMA3 OSC Bridge interface.
 * Handles bidirectional UDP communication with grandMA3 onPC / consoles.
 */
class MA3 extends EventEmitter {
  /**
   * Create an MA3 OSC Bridge instance.
   * @param {string} [host='127.0.0.1'] IP destination where MA3 listens.
   * @param {number} [outPort=9000] Port where MA3 receives OSC (OSC In in MA3).
   * @param {number} [inPort=9001] Local port to listen for MA3 feedback (OSC Out in MA3).
   */
  constructor(host = "127.0.0.1", outPort = 9000, inPort = 9001) {
    super();

    this.host = host;
    this.outPort = outPort;
    this.inPort = inPort;
    this.receivedCount = 0;
    this.lastMessageAt = null;
    this.lastAddress = null;
    this.feedbackListening = false;
    this.lastError = null;
    this.outputEnabled = null;

    /** @type {Client} */
    this.client = new Client(this.host, this.outPort);
    this.client.on("error", (err) => {
      this.lastError = err.message;
      console.error("[MA3] OSC client error:", err);
    });

    /** @type {Server | null} */
    this.server = null;
  }

  /**
   * Start the inbound OSC UDP server.
   * @private
   * @returns {Promise<void>}
   */
  _initServer() {
    return new Promise((resolve, reject) => {
      let settled = false;
      this.server = new Server(this.inPort, "0.0.0.0", () => {
        this.feedbackListening = true;
        this.lastError = null;
        settled = true;
        console.log(`[MA3] OSC Listener active on 0.0.0.0:${this.inPort}`);
        resolve();
      });

      this.server.on("message", (msg) => {
        const address = msg[0];
        const args = msg.slice(1);
        this.receivedCount++;
        this.lastMessageAt = Date.now();
        this.lastAddress = address;

        this.emit("osc", address, args);
        this._parseIncoming(address, args);
      });

      this.server.on("error", (err) => {
        this.feedbackListening = false;
        this.lastError = err.message;
        console.error("[MA3] Server Error:", err);
        if (!settled) reject(err);
      });
    });
  }

  async _setOutputEnabled(enabled) {
    await this.client.send(
      "/cmd",
      `Set OSC Property "EnableOutput" ${enabled ? "true" : "false"}`,
    );
    this.outputEnabled = enabled;
  }

  /** Toggle grandMA3 OSC Output from the command line over OSC. */
  setOutputEnabled(enabled) {
    return this._setOutputEnabled(enabled);
  }

  /** Disable MA3 output while binding, since onPC can reserve its output port. */
  async initialize() {
    try {
      await this._setOutputEnabled(false);
    } catch (err) {
      console.warn(
        "[MA3] Could not disable OSC Output before binding:",
        err.message,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    let bindError = null;
    try {
      await this._initServer();
    } catch (err) {
      bindError = err;
    }
    try {
      await this._setOutputEnabled(true);
    } catch (err) {
      console.warn("[MA3] Could not re-enable OSC Output:", err.message);
    }
    if (bindError) throw bindError;
  }

  /** Rebind OSC endpoints and repeat the MA3 output-port handoff. */
  async configure(host, outPort, inPort) {
    try {
      await this._setOutputEnabled(false);
    } catch (err) {
      console.warn(
        "[MA3] Could not disable OSC Output before rebind:",
        err.message,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const previousServer = this.server;
    const previousClient = this.client;
    this.server = null;
    this.feedbackListening = false;
    if (previousServer) {
      await new Promise((resolve) => {
        try {
          previousServer.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    if (previousClient) {
      try {
        await previousClient.close();
      } catch {
        /* already closed */
      }
    }

    this.host = host;
    this.outPort = outPort;
    this.inPort = inPort;
    this.client = new Client(this.host, this.outPort);
    this.client.on("error", (err) => {
      this.lastError = err.message;
      console.error("[MA3] OSC client error:", err);
    });

    let bindError = null;
    try {
      await this._initServer();
    } catch (err) {
      bindError = err;
    }
    try {
      await this._setOutputEnabled(true);
    } catch (err) {
      console.warn("[MA3] Could not re-enable OSC Output:", err.message);
    }
    if (bindError) throw bindError;
  }

  /** Restart a named MA3 plugin using its normal Off and Go+ functions. */
  async restartPlugin(name) {
    await this.client.send("/cmd", `Off Plugin "${name}"`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await this.client.send("/cmd", `Plugin "${name}"`);
  }

  /**
   * Parse incoming custom OSC paths matching your Lua script.
   * @private
   * @param {string} address
   * @param {any[]} args
   * @returns {void}
   */
  _parseIncoming(address, args) {
    // 1. Command Keys (/ma3/key/<name>) -> Matches Lua: "T,1" or "F,0"
    const keyMatch = address.match(/^\/ma3\/key\/([a-zA-Z0-9_]+)$/);
    if (keyMatch) {
      const keyName = keyMatch[1].toLowerCase();
      const state =
        args[0] === true || args[0] === "T" || args[0] === 1 || args[1] === 1
          ? 1
          : 0;
      this.emit("key", keyName, state);
      return;
    }

    // 2. Page Sync (/ma3/page)
    if (address === "/ma3/page") {
      const pageNum =
        typeof args[0] === "number" ? args[0] : parseInt(args[0], 10);
      if (!isNaN(pageNum)) this.emit("page", pageNum);
      return;
    }

    // 3. Executor Faders / Encoders (/ma3/exec/fader/<execNum>)
    const execFaderMatch = address.match(/^\/ma3\/exec\/fader\/(\d+)$/);
    if (execFaderMatch) {
      const execNum = parseInt(execFaderMatch[1], 10);
      const val = typeof args[0] === "number" ? args[0] : 0;
      this.emit("exec_fader", execNum, val);
      return;
    }

    // 4. Executor Button LEDs (/ma3/exec/led/<execNum>)
    const execLedMatch = address.match(/^\/ma3\/exec\/led\/(\d+)$/);
    if (execLedMatch) {
      const execNum = parseInt(execLedMatch[1], 10);
      const state = typeof args[0] === "number" ? args[0] : 0; // 0=Off, 1=Populated(On), 2=Running(Blink)
      this.emit("exec_led", execNum, state);
      return;
    }

    // 4b. Executor Slot Key Function (/ma3/exec/key/<execNum>)
    const execKeyFuncMatch = address.match(/^\/ma3\/exec\/key\/(\d+)$/);
    if (execKeyFuncMatch) {
      const execNum = parseInt(execKeyFuncMatch[1], 10);
      const keyFunc = typeof args[0] === "string" ? args[0] : "Empty";
      this.emit("exec_key", execNum, keyFunc);
      return;
    }

    // 4c. Executor Selectable Flag (/ma3/exec/selectable/<execNum>)
    const execSelectableMatch = address.match(/^\/ma3\/exec\/selectable\/(\d+)$/);
    if (execSelectableMatch) {
      const execNum = parseInt(execSelectableMatch[1], 10);
      const canSelect = typeof args[0] === "number" ? args[0] === 1 : false;
      this.emit("exec_selectable", execNum, canSelect);
      return;
    }

    // 5. Special Executors (/ma3/special/<num>/value, /name, /text)
    const specialValMatch = address.match(/^\/ma3\/special\/(\d+)\/value$/);
    if (specialValMatch) {
      const specialNum = parseInt(specialValMatch[1], 10);
      const val = typeof args[0] === "number" ? args[0] : 0;
      this.emit("special_value", specialNum, val);
      return;
    }

    const specialNameMatch = address.match(/^\/ma3\/special\/(\d+)\/name$/);
    if (specialNameMatch) {
      const specialNum = parseInt(specialNameMatch[1], 10);
      const name = typeof args[0] === "string" ? args[0] : "";
      this.emit("special_name", specialNum, name);
      return;
    }

    const specialTextMatch = address.match(/^\/ma3\/special\/(\d+)\/text$/);
    if (specialTextMatch) {
      const specialNum = parseInt(specialTextMatch[1], 10);
      const text = typeof args[0] === "string" ? args[0] : "";
      this.emit("special_text", specialNum, text);
      return;
    }

    // 6. Native Master Feedback Fallback
    const masterNodeMatch = address.match(/^\/14\.13\.(\d+)\.(\d+)$/);
    if (masterNodeMatch && args.length >= 3) {
      const group = parseInt(masterNodeMatch[1], 10);
      const index = parseInt(masterNodeMatch[2], 10);
      const dataType = args[0];
      const value = typeof args[2] === "number" ? args[2] : 0;
      this.emit("master_feedback", group, index, dataType, value);
      return;
    }
  }

  /**
   * Dynamically set the level (0-100%) of whatever object is assigned to SpecialExecutor <specialNum>.
   * @param {number} specialNum (1..5)
   * @param {number} value (0..100)
   */
  setSpecialExec(specialNum, value) {
    const v = Math.max(0, Math.min(100, Math.round(value)));
    const lua = [
      `local p=CurrentProfile()`,
      `local s=(p and (p.SpecialExecutors or p[9]) and (p.SpecialExecutors or p[9])[${specialNum}]) or (ObjectList('SpecialExecutor ${specialNum}') or {})[1]`,
      `if s and s.Object then`,
      `local o=s.Object`,
      `if o.NormedValue~=nil then Cmd(o:ToAddr()..' At ${v}')`,
      `else local t=(s.Fader and s.Fader~='') and s.Fader or 'FaderMaster'; s:SetFader({token=t,value=${v}}) end`,
      `end`,
    ].join(" ");
    this.cmd(`Lua "${lua}"`);
  }

  /**
   * Trigger the encoder push button action assigned to SpecialExecutor <specialNum>:
   * - SpeedMaster: executes LearnSpeed (tap tempo) unless s.Key is a dedicated speed function.
   * - Black (or GrandMaster Master 2.1): toggles between Black On and Black Off on each press.
   * - Highlight / Solo / other Masters & Sequences: executes s.Key or Toggle.
   * @param {number} specialNum (1..5)
   */
  pressSpecialExec(specialNum) {
    const lua = [
      `local p=CurrentProfile()`,
      `local s=(p and (p.SpecialExecutors or p[9]) and (p.SpecialExecutors or p[9])[${specialNum}]) or (ObjectList('SpecialExecutor ${specialNum}') or {})[1]`,
      `if s and s.Object then`,
      `local o=s.Object; local addr=o:ToAddr(); local k=s.Key or ''`,
      `local pName=(o.Parent and o:Parent() and o:Parent().Name) or ''`,
      `local isSpeed=(o:GetClass()=='MasterSpeed' or pName=='Speed')`,
      `local isGM=(pName=='Grand' and o.Name=='Master')`,
      `if isSpeed then`,
      `if k=='LearnSpeed' or k=='Learn' or k=='DoubleSpeed' or k=='HalfSpeed' or k=='Speed1' or k=='Pause' then Cmd(k..' '..addr)`,
      `else Cmd('LearnSpeed '..addr) end`,
      `elseif k=='Black' or (isGM and (k=='' or k=='Toggle')) then`,
      `local v=UserVars(); local vn='SE_BLACK_${specialNum}'`,
      `if GetVar(v,vn)=='1' then SetVar(v,vn,'0'); Cmd('Black Off '..addr)`,
      `else SetVar(v,vn,'1'); Cmd('Black On '..addr) end`,
      `elseif k~='' and k~='Empty' and k~='None' then Cmd(k..' '..addr)`,
      `else Cmd('Toggle '..addr) end`,
      `end`,
    ].join(" ");
    this.cmd(`Lua "${lua}"`);
  }

  /**
   * Safely select an executor only if its assigned object (or multi-row base object) is selectable
   * (Sequence, Timecode, Timer), preventing "Illegal object: Select Executor 20X" on Group Masters.
   * @param {number} execNum
   */
  selectExec(execNum) {
    const col = execNum % 100;
    const lua = [
      `local e=GetExecutor(${execNum})`,
      `if not (e and e.Object) then`,
      `for r=1,4 do local b=GetExecutor(r*100+${col}); if b and b.Object then e=b; break end end`,
      `end`,
      `if e and e.Object then`,
      `local c=e.Object:GetClass()`,
      `if c=='Sequence' or c=='Timecode' or c=='Timer' then Cmd('Select '..e.Object:ToAddr()) end`,
      `end`,
    ].join(" ");
    this.cmd(`Lua "${lua}"`);
  }

  /**
   * Trigger a physical hardware key press on an executor.
   * @param {number} page
   * @param {number} exec
   * @param {boolean} pressed
   */
  pressExecKey(page, exec, pressed) {
    this.client.send(`/Page${page}/Key${exec}`, pressed ? 1 : 0);
  }

  /**
   * Send raw OSC packet to MA3.
   * @param {string} address
   * @param {any} [value]
   */
  send(address, value) {
    if (value !== undefined) {
      this.client.send(address, value);
    } else {
      this.client.send(address);
    }
  }

  /**
   * Execute an MA3 command directly via /cmd.
   * @param {string} cmdString
   */
  cmd(cmdString) {
    this.client.send("/cmd", cmdString);
  }

  /**
   * Simulates a physical hardware key tap on the grandMA3 console using auto-generated Quickeys.
   * @param {string} keyName The exact name of the key (e.g., "Store", "Clear", "Please")
   */
  async pressHardkey(keyName) {
    const qkName = `OSC_${keyName}`;
    this.client.send("/cmd", `Quickey "${qkName}" Press`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    this.client.send("/cmd", `Quickey "${qkName}" Unpress`);
  }

  /**
   * Send relative endless encoder step.
   * @param {number} encoderIndex
   * @param {number} direction
   */
  sendEncoder(encoderIndex, direction) {
    this.client.send(`/proplugins/encoder/${encoderIndex}`, direction);
  }

  close() {
    if (this.server) {
      this.server.close();
    }
  }
}

module.exports = MA3;