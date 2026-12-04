export interface OnboardResult {
    deviceUuid: string;
    obtUuid: string;
    ownerPskHex: string;
    securePort: number;
}
/** Discover the TV's OCF secure DTLS port and device UUID over plain CoAP. */
export declare function discover(ip: string): Promise<{
    securePort: number;
    deviceUuid: string;
}>;
/** Ask the TV to display its Random-PIN (plain CoAP `oxmsel=1`). */
export declare function triggerPin(ip: string): Promise<void>;
/** Own the TV with `pin` and point it at our local OCF cloud `cis`. */
export declare function onboardTv(ip: string, pin: string, options: {
    obtUuid: string;
    caDer: Buffer;
    cloudUuid: string;
    cis: string;
    accessToken: string;
    deviceUuid?: string;
    securePort?: number;
}): Promise<OnboardResult>;
/** Release the TV back to SmartThings (`POST /oic/sec/pstat {cm:1}`). */
export declare function releaseTv(ip: string, obtUuid: string, ownerPskHex: string, securePort?: number): Promise<void>;
/** Detect the LAN IP that routes to `tvIp` (falls back to first non-internal IPv4). */
export declare function detectLocalIp(tvIp?: string): Promise<string | null>;
