# MA3 X-Touch Bridge

A Node.js bridge between grandMA3 and the Behringer X-Touch Compact. It also includes a browser-based controller emulator and settings page, so you can try the interface without the hardware.

## Requirements

- Node.js (the current LTS release is recommended)
- grandMA3 onPC or a console with OSC enabled
- A Behringer X-Touch Compact connected over USB (optional; the web emulator works without it)

## Install and start

1. Connect and power on the X-Touch Compact before starting the bridge.
2. In a terminal, go to the project folder and install dependencies:

   ```sh
   npm install
   ```

3. Start the bridge:

   ```sh
   npm start
   ```

4. Open [http://localhost:3000](http://localhost:3000).

The bridge looks for an X-Touch Compact when it starts. If it is not found, the web emulator still works in virtual mode; connect the device and restart the bridge to use the hardware.

## Configure grandMA3 OSC

The bridge uses separate OSC ports for each direction. The defaults are MA3 input `9000` and bridge feedback `9001`.

1. In grandMA3, enable OSC Input and OSC Output.
2. Add or configure an OSC input line using the bridge's MA3 input port (`9000` by default). Enable **Receive** and **Receive Command**.
3. Add or configure an OSC output line using the bridge feedback port (`9001` by default). Enable **Send** and set its destination IP to the computer running the bridge. If MA3 and the bridge run on the same computer, use `127.0.0.1`.
4. In the bridge's **Settings** page, set the grandMA3 address and matching ports, then select **Save all settings**. Keep the two port numbers different.

If MA3 is on a different computer or console, use its network address as the grandMA3 address in the bridge. The OSC output destination should still be the address of the computer running the bridge.

## Enable feedback with the Lua plugin

The included `lua/Command_Keys_OSC.lua` plugin sends page, executor, fader, and command-key feedback to the bridge. Import it into the grandMA3 show as a plugin, then:

1. In the Lua file, change the destination in `udp:setpeername("127.0.0.1", 9001)` to the bridge computer's IP address and feedback port if the bridge is not running on the same computer, or if you changed the port.
2. In the bridge **Settings** page, enter the plugin's pool name in **Feedback plugin name**. This lets the bridge restart the plugin during OSC startup recovery; leave it blank if you do not want the bridge to restart it.
3. Run the plugin in grandMA3. Run it again to stop its feedback loop.

When started, the plugin creates the `OSC_` command Quickeys used by the bridge (IDs 901–915). Make sure the plugin is running when you test feedback.

## Troubleshooting

- **The web page does not open:** Check that the bridge is still running and visit `http://localhost:3000` on the same computer. If you changed `WEB_PORT`, use that port instead.
- **X-Touch is not detected:** Connect it before starting the bridge and check that it appears as a MIDI device. The bridge only checks for the device at startup.
- **MA3 does not respond:** Check that OSC Input is enabled, the input port matches the bridge setting, and both **Receive** and **Receive Command** are enabled.
- **There is no feedback:** Confirm the plugin is running, OSC Output is enabled, and its destination IP and port point to the bridge computer and feedback port. Check firewall rules if the devices are on different computers.
- **Ports do not bind or settings fail:** Ensure the input and feedback ports differ and are not already occupied by another application.

The browser interface has no login and is available to other devices on the network. Use it only on a trusted network. Settings are saved in the local `settings.json`, which is intentionally ignored by Git.

This is an independent community project and is not affiliated with MA Lighting or Behringer.
