// Standalone X-Touch Compact hardware tester. Run with: node test-xtouch.js
const readline = require('readline');
const XTouch = require('./xtouch');

let xt;
try {
    xt = new XTouch('X-TOUCH COMPACT');
} catch (error) {
    console.error(`[X-Touch] ${error.message}`);
    console.error('Connect the X-Touch Compact and close the MA3 bridge before running this tester.');
    process.exit(1);
}

const ledModes = new Map([
    ['off', 'off'], ['0', 'off'],
    ['on', 'on'], ['1', 'on'],
    ['blink', 'blink'], ['blinking', 'blink'], ['2', 'blink']
]);

const printHelp = () => {
    console.log(`
Commands:
  mode <encoder 1-16> <0-4>                  Set ring mode: 0 Single, 1 Pan, 2 Fan, 3 Spread, 4 Trim
  value <encoder 1-16> <0-100> [blink] [all]  Set ring by percentage
  raw <encoder 1-16> <0-28>                   Send raw ring command
  button <channel 1-8> <button 1-4> <state>   Set channel button LED (off/on/blink)
  special <button 1-7> <state>                Set special button LED (off/on/blink)
  status <1-2> <off|on|0-127>                 Set status LED 1 (CC42) or 2 (CC43)
  alloff                                       Turn all controllable LEDs off
  help                                         Show these commands
  quit                                         Exit

Ring raw commands: 0 off, 1-13 solid left-to-right, 14-26 blinking left-to-right,
                   27 all on, 28 all blinking.
`);
};

const logButtonEvents = (label, button) => {
    button.on('raw_down', () => console.log(`[INPUT] ${label} down`));
    button.on('raw_up', () => console.log(`[INPUT] ${label} up`));
    button.on('single', () => console.log(`[INPUT] ${label} single`));
    button.on('double', () => console.log(`[INPUT] ${label} double`));
    button.on('hold', () => console.log(`[INPUT] ${label} hold`));
};

for (let index = 1; index <= 16; index++) {
    const encoder = xt.encoders[index];
    encoder.on('turn', (direction, raw) => {
        console.log(`[INPUT] Encoder ${index} ${direction > 0 ? 'right' : 'left'} (raw ${raw})`);
    });
    logButtonEvents(`Encoder ${index} push`, encoder.button);
}

for (let channel = 1; channel <= 8; channel++) {
    for (let buttonIndex = 1; buttonIndex <= 4; buttonIndex++) {
        logButtonEvents(`Channel ${channel} button ${buttonIndex}`, xt.chButtons[channel][buttonIndex]);
    }
    xt.faders[channel].on('change', value => console.log(`[INPUT] Fader ${channel}: ${value}/127`));
    xt.faders[channel].on('touch', touched => console.log(`[INPUT] Fader ${channel} ${touched ? 'touched' : 'released'}`));
}

xt.faders[9].on('change', value => console.log(`[INPUT] Master fader: ${value}/127`));
xt.faders[9].on('touch', touched => console.log(`[INPUT] Master fader ${touched ? 'touched' : 'released'}`));
for (let index = 1; index <= 7; index++) logButtonEvents(`Special button ${index}`, xt.special[index]);

function allOff() {
    for (const encoder of Object.values(xt.encoders)) encoder.setLedValueRaw(0);
    for (const row of Object.values(xt.chButtons)) {
        for (const button of Object.values(row)) button.setLed('off');
    }
    for (const button of Object.values(xt.special)) button.setLed('off');
    for (const led of Object.values(xt.statusLeds)) led.setLed(false);
}

function handleCommand(line) {
    const [command = '', ...args] = line.trim().split(/\s+/);
    if (!command) return;

    const number = (value, min, max) => {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
    };
    const bad = usage => console.log(`Usage: ${usage}`);

    switch (command.toLowerCase()) {
        case 'help':
            printHelp();
            break;
        case 'mode': {
            const encoderIndex = number(args[0], 1, 16);
            const mode = number(args[1], 0, 4);
            if (encoderIndex === null || mode === null) return bad('mode <encoder 1-16> <0-4>');
            xt.encoders[encoderIndex].setLedMode(mode);
            console.log(`[OUTPUT] Encoder ${encoderIndex} mode ${mode} on CC ${xt.encoders[encoderIndex].cc}`);
            break;
        }
        case 'value': {
            const encoderIndex = number(args[0], 1, 16);
            const percent = number(args[1], 0, 100);
            if (encoderIndex === null || percent === null) return bad('value <encoder 1-16> <0-100> [blink] [all]');
            const flags = args.slice(2).map(value => value.toLowerCase());
            if (flags.some(flag => !['blink', 'blinking', 'all'].includes(flag))) return bad('value <encoder 1-16> <0-100> [blink] [all]');
            const encoder = xt.encoders[encoderIndex];
            const blinking = flags.includes('blink') || flags.includes('blinking');
            const all = flags.includes('all');
            encoder.setLedValue(percent, blinking, all);
            console.log(`[OUTPUT] Encoder ${encoderIndex} ring command ${encoder.currentRingCommand} on CC ${encoder.ledCC}`);
            break;
        }
        case 'raw': {
            const encoderIndex = number(args[0], 1, 16);
            const raw = number(args[1], 0, 28);
            if (encoderIndex === null || raw === null) return bad('raw <encoder 1-16> <0-28>');
            const encoder = xt.encoders[encoderIndex];
            encoder.setLedValueRaw(raw);
            console.log(`[OUTPUT] Encoder ${encoderIndex} ring command ${raw} on CC ${encoder.ledCC}`);
            break;
        }
        case 'button': {
            const channel  = number(args[0], 1, 8);
            const buttonIndex = number(args[1], 1, 4);
            const mode = ledModes.get((args[2] || '').toLowerCase());
            if (channel === null || buttonIndex === null || !mode) return bad('button <channel 1-8> <button 1-4> <off|on|blink>');
            xt.chButtons[channel][buttonIndex].setLed(mode);
            console.log(`[OUTPUT] Channel ${channel} button ${buttonIndex} LED ${mode}`);
            break;
        }
        case 'special': {
            const index = number(args[0], 1, 7);
            const mode = ledModes.get((args[1] || '').toLowerCase());
            if (index === null || !mode) return bad('special <button 1-7> <off|on|blink>');
            xt.special[index].setLed(mode);
            console.log(`[OUTPUT] Special button ${index} LED ${mode}`);
            break;
        }
        case 'status': {
            const index = number(args[0], 1, 2);
            const state = (args[1] || '').toLowerCase();
            if (index === null || (!['off', 'on'].includes(state) && number(state, 0, 127) === null)) {
                return bad('status <1-2> <off|on|0-127>');
            }
            const led = xt.statusLeds[index];
            led.setLed(state === 'on' ? true : state === 'off' ? false : Number(state));
            console.log(`[OUTPUT] Status LED ${index} (CC ${led.cc}) ${led.isOn ? 'on' : 'off'}`);
            break;
        }
        case 'alloff':
            allOff();
            console.log('[OUTPUT] All controllable LEDs off');
            break;
        case 'quit':
        case 'exit':
            close();
            break;
        default:
            console.log(`Unknown command: ${command}. Type help for commands.`);
    }
}

let closing = false;
const prompt = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'xtouch> ' });

function close() {
    if (closing) return;
    closing = true;
    allOff();
    prompt.close();
    if (typeof xt.input.close === 'function') xt.input.close();
    if (typeof xt.output.close === 'function') xt.output.close();
}

prompt.on('line', line => {
    try { handleCommand(line); }
    catch (error) { console.error(`[ERROR] ${error.message}`); }
    if (!closing) prompt.prompt();
});
prompt.on('close', () => process.exit(0));
process.on('SIGINT', close);

allOff();
console.log('X-Touch Compact tester connected. Move/touch controls to see input events.');
printHelp();
prompt.prompt();
