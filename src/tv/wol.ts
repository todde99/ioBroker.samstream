import dgram from 'node:dgram';

export const WOL_PORT = 9;
export const DEFAULT_WOL_TARGET = '255.255.255.255';

const HEX_MAC = /^[0-9a-f]{12}$/;

/** Return `aa:bb:cc:dd:ee:ff` for any common MAC notation. */
export function normalizeMac(mac: string): string {
    const digits = mac.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    if (!HEX_MAC.test(digits)) {
        throw new Error(`Invalid MAC address: ${mac}`);
    }
    return digits.match(/.{2}/g)!.join(':');
}

/** 6 x 0xFF followed by the MAC repeated 16 times. */
export function magicPacket(mac: string): Buffer {
    const raw = Buffer.from(normalizeMac(mac).replace(/:/g, ''), 'hex');
    const packet = Buffer.alloc(6 + 16 * 6);
    packet.fill(0xff, 0, 6);
    for (let i = 0; i < 16; i++) {
        raw.copy(packet, 6 + i * 6);
    }
    return packet;
}

/** Send Wake-on-LAN magic packets over UDP. */
export async function sendMagicPacket(
    mac: string,
    target: string = DEFAULT_WOL_TARGET,
    port: number = WOL_PORT,
    repeat = 3,
): Promise<void> {
    const packet = magicPacket(mac);
    const socket = dgram.createSocket('udp4');
    try {
        await new Promise<void>((resolve, reject) => {
            socket.once('error', reject);
            socket.bind(0, () => {
                socket.setBroadcast(true);
                resolve();
            });
        });
        for (let i = 0; i < repeat; i++) {
            await new Promise<void>((resolve, reject) => {
                socket.send(packet, 0, packet.length, port, target, (err) => {
                    if (err) {
                        reject(err);
                    } else {
                        resolve();
                    }
                });
            });
        }
    } finally {
        socket.close();
    }
}
