// Raw X-Touch Compact MIDI tester. Run with: node test-midi.js
// Sends MIDI messages directly through easymidi, without using xtouch.js mappings.
const readline = require('readline');
const easymidi = require('easymidi');

const DEVICE_NAME = 'X-TOUCH COMPACT';
const inputs = easymidi.getInputs();
const outputs = easymidi.getOutputs();
const inputName = inputs.find(name => name.toUpperCase().includes(DEVICE_NAME));
const outputName = outputs.find(name => name.toUpperCase().includes(DEVICE_NAME));

if (!inputName || !outputName) {
    console.error('Could not find the X-Touch MIDI ports. Available ports:');
    console.log('Inputs:');
    inputs.forEach(name => console.log(`  ${name}`));
    console.log('Outputs:');
    outputs.forEach(name => console.log(`  ${name}`));
    process.exit(1);
}

const input = new easymidi.Input(inputName);
const output = new easymidi.Output(outputName);

console.log(`MIDI input:  ${inputName}`);
console.log(`MIDI output: ${outputName}`);
console.log('Incoming MIDI is printed below. Commands send raw MIDI directly.');
console.log([
    '',
    'Commands:',
    '  note <0-127> <velocity 0-127> [channel 1-16]  Send Note On (velocity 0 turns LED off)',
    '  off <0-127> [channel 1-16]                    Send Note Off',
    '  cc <0-127> <value 0-127> [channel 1-16]       Send Control Change',
    '  help                                           Show commands',
    '  quit                                           Exit',
    '',
    'Examples:',
    '  note 25 1        Try turning on note LED 25',
    '  note 25 0        Turn off note LED 25',
    '  cc 26 13         Try sending value 13 to CC 26',
    ''
].join('\n'));

input.on('noteon', msg => console.log(`[IN noteon ] note=${msg.note} velocity=${msg.velocity} channel=${msg.channel + 1}`));
input.on('noteoff', msg => console.log(`[IN noteoff] note=${msg.note} velocity=${msg.velocity} channel=${msg.channel + 1}`));
input.on('cc', msg => console.log(`[IN cc     ] cc=${msg.controller} value=${msg.value} channel=${msg.channel + 1}`));

const prompt = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'midi> ' });
let closing = false;

function close() {
    if (closing) return;
    closing = true;
    prompt.close();
    input.close();
    output.close();
}

function parseIntInRange(value, min, max) {
    if (!/^-?\d+$/.test(value || '')) return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= min && number <= max ? number : null;
}

prompt.on('line', line => {
    const [command = '', ...args] = line.trim().split(/\s+/);
    const cmd = command.toLowerCase();
    if (!cmd) return prompt.prompt();
    if (cmd === 'quit' || cmd === 'exit') return close();
    if (cmd === 'help') {
        console.log('Use: note <note> <velocity> [channel], off <note> [channel], or cc <controller> <value> [channel].');
        return prompt.prompt();
    }

    const channelArg = cmd === 'off' ? args[1] : args[2];
    const channel = channelArg === undefined ? 1 : parseIntInRange(channelArg, 1, 16);
    let type;
    let data;
    if (cmd === 'note') {
        const note = parseIntInRange(args[0], 0, 127);
        const velocity = parseIntInRange(args[1], 0, 127);
        if (note === null || velocity === null || channel === null || args.length > 3) {
            console.log('Usage: note <0-127> <velocity 0-127> [channel 1-16]');
            return prompt.prompt();
        }
        type = 'noteon';
        data = { note, velocity, channel: channel - 1 };
    } else if (cmd === 'off') {
        const note = parseIntInRange(args[0], 0, 127);
        if (note === null || channel === null || args.length > 2) {
            console.log('Usage: off <0-127> [channel 1-16]');
            return prompt.prompt();
        }
        type = 'noteoff';
        data = { note, velocity: 0, channel: channel - 1 };
    } else if (cmd === 'cc') {
        const controller = parseIntInRange(args[0], 0, 127);
        const value = parseIntInRange(args[1], 0, 127);
        if (controller === null || value === null || channel === null || args.length > 3) {
            console.log('Usage: cc <0-127> <value 0-127> [channel 1-16]');
            return prompt.prompt();
        }
        type = 'cc';
        data = { controller, value, channel: channel - 1 };
    } else {
        console.log(`Unknown command: ${command}. Type help for commands.`);
        return prompt.prompt();
    }

    try {
        output.send(type, data);
        console.log(`[OUT ${type}] ${JSON.stringify(data)}`);
    } catch (error) {
        console.error(`[ERROR] ${error.message}`);
    }
    prompt.prompt();
});

prompt.on('close', () => process.exit(0));
process.on('SIGINT', close);
