# MA3 X-Touch Bridge

A small Node.js bridge between grandMA3 and the Behringer X-Touch Compact. It includes a browser-based controller emulator and settings page, so the interface can also be used without the hardware.

## Start

Install [Node.js](https://nodejs.org/), then run:

```sh
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000). The bridge looks for an X-Touch Compact at startup and uses virtual controls when it is not connected.

## grandMA3 OSC setup

The default ports are MA3 OSC Input `9000` and bridge feedback `9001`. In grandMA3, enable OSC Input and Output. Enable **Receive** and **Receive Command** on the input configuration, and configure an output destination to the computer running this bridge on port `9001`. Set the ports and feedback plugin name on the Settings page. The included Lua plugin in `lua/` broadcasts page, executor, fader, and command-key feedback to the bridge. If you change the feedback port, update the Lua plugin's destination port too.

Settings are saved to the local `settings.json`, which is intentionally ignored by Git.

## Notes

The web interface has no login, so use it only on a trusted network. This project is an independent community project and is not affiliated with MA Lighting or Behringer.
