export interface CloudIdentity {
    cloudUuid: string;
    caCertPem: string;
    caKeyPem: string;
}
export interface ServerCredentials {
    chainPem: string;
    keyPem: string;
}
export declare function caCertDer(identity: CloudIdentity): Buffer;
/** Generate a new ECDSA P-256 CA and cloud UUID. */
export declare function generateIdentity(cloudUuid?: string): Promise<CloudIdentity>;
/** Issue a server certificate (chain PEM + key PEM) with CN = cloudUuid and SAN = host. */
export declare function issueServerCertificate(identity: CloudIdentity, host: string): Promise<ServerCredentials>;
