"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_WOL_TARGET = exports.WOL_PORT = void 0;
exports.normalizeMac = normalizeMac;
exports.magicPacket = magicPacket;
exports.sendMagicPacket = sendMagicPacket;
const node_dgram_1 = __importDefault(require("node:dgram"));
exports.WOL_PORT = 9;
exports.DEFAULT_WOL_TARGET = '255.255.255.255';
const HEX_MAC = /^[0-9a-f]{12}$/;
/** Return `aa:bb:cc:dd:ee:ff` for any common MAC notation. */
function normalizeMac(mac) {
    const digits = mac.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    if (!HEX_MAC.test(digits)) {
        throw new Error(`Invalid MAC address: ${mac}`);
    }
    return digits.match(/.{2}/g).join(':');
}
/** 6 x 0xFF followed by the MAC repeated 16 times. */
function magicPacket(mac) {
    const raw = Buffer.from(normalizeMac(mac).replace(/:/g, ''), 'hex');
    const packet = Buffer.alloc(6 + 16 * 6);
    packet.fill(0xff, 0, 6);
    for (let i = 0; i < 16; i++) {
        raw.copy(packet, 6 + i * 6);
    }
    return packet;
}
/** Send Wake-on-LAN magic packets over UDP. */
async function sendMagicPacket(mac, target = exports.DEFAULT_WOL_TARGET, port = exports.WOL_PORT, repeat = 3) {
    const packet = magicPacket(mac);
    const socket = node_dgram_1.default.createSocket('udp4');
    try {
        await new Promise((resolve, reject) => {
            socket.once('error', reject);
            socket.bind(0, () => {
                socket.setBroadcast(true);
                resolve();
            });
        });
        for (let i = 0; i < repeat; i++) {
            await new Promise((resolve, reject) => {
                socket.send(packet, 0, packet.length, port, target, (err) => {
                    if (err) {
                        reject(err);
                    }
                    else {
                        resolve();
                    }
                });
            });
        }
    }
    finally {
        socket.close();
    }
}
