export declare const NOTIFIER_PORT = 8181;
export interface NotifyOptions {
    icon?: string;
    image?: string;
    port?: number;
}
export declare function validateImageUrl(value?: string): string;
export declare function buildSignedNotifyUrl(host: string, secret: string, title: string, content: string, options?: NotifyOptions): string;
export declare function checkNotifierAlive(host: string, port?: number): Promise<boolean>;
export declare function postNativeNotification(host: string, secret: string, title: string, content: string, options?: NotifyOptions): Promise<{
    ok: boolean;
    status?: number;
    error?: string;
}>;
