const dgram = require('dgram');
const server = dgram.createSocket('udp4');

const PORT = 9001;

server.on('error', (err) => {
    console.error(`[Sniffer Error]:\n${err.stack}`);
    server.close();
});

server.on('message', (msg, rinfo) => {
    console.log(`[RAW PACKET RECEIVED from ${rinfo.address}:${rinfo.port}] Length: ${msg.length} bytes`);
    console.log(`Hex: ${msg.toString('hex')}`);
    console.log(`ASCII/Text: ${msg.toString('ascii')}\n`);
});

server.on('listening', () => {
    const address = server.address();
    console.log(`[Sniffer] Listening for raw UDP packets on 0.0.0.0:${address.port}`);
    console.log(`-> Now go into MA3, move a fader or press a button, and watch this screen.`);
});

server.bind(PORT);