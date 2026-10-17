const easymidi = require('easymidi');

const DEVICE_NAME = 'X-TOUCH COMPACT';

// Find the correct input port
const inputs = easymidi.getInputs();
const inputName = inputs.find(i => i.includes(DEVICE_NAME));

if (!inputName) {
    console.error(`❌ Could not find "${DEVICE_NAME}".`);
    console.log(`Available MIDI Inputs:`);
    inputs.forEach(i => console.log(`  - ${i}`));
    process.exit(1);
}

console.log(`✅ Connected to: ${inputName}`);
console.log(`Listening for raw MIDI data... (Press CTRL+C to exit)\n`);
console.log(`--------------------------------------------------`);

const input = new easymidi.Input(inputName);

// Listen for Buttons (Note On)
input.on('noteon', (msg) => {
    // Velocity > 0 is a press, Velocity 0 is a release (on some controllers)
    console.log(`[NOTE ON]  Note: ${msg.note.toString().padEnd(3)} | Velocity: ${msg.velocity.toString().padEnd(3)} | Channel: ${msg.channel}`);
});

// Listen for Buttons (Note Off)
input.on('noteoff', (msg) => {
    console.log(`[NOTE OFF] Note: ${msg.note.toString().padEnd(3)} | Velocity: ${msg.velocity.toString().padEnd(3)} | Channel: ${msg.channel}`);
});

// Listen for Faders and Encoders (Control Change)
input.on('cc', (msg) => {
    console.log(`[CC]       Controller: ${msg.controller.toString().padEnd(3)} | Value: ${msg.value.toString().padEnd(3)} | Channel: ${msg.channel}`);
});