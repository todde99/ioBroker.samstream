export declare const WOL_PORT = 9;
export declare const DEFAULT_WOL_TARGET = "255.255.255.255";
/** Return `aa:bb:cc:dd:ee:ff` for any common MAC notation. */
export declare function normalizeMac(mac: string): string;
/** 6 x 0xFF followed by the MAC repeated 16 times. */
export declare function magicPacket(mac: string): Buffer;
/** Send Wake-on-LAN magic packets over UDP. */
export declare function sendMagicPacket(mac: string, target?: string, port?: number, repeat?: number): Promise<void>;
