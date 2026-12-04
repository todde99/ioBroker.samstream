export interface TvSetting {
    key: string;
    value: string | null;
    label: string | null;
    choices: string[];
    dimmed: boolean;
    placeholder: boolean;
}
export interface TvSource {
    sourceId: string;
    name: string;
    current: boolean;
    powered: boolean;
}
/** Reader/commander for the TV's `com.samsung.tv.mobilebff` WebSocket channel. */
export declare class SettingsChannel {
    private readonly host;
    private readonly token?;
    private readonly name;
    private readonly onToken?;
    constructor(host: string, options: {
        token?: string;
        name: string;
        onToken?: (token: string) => void;
    });
    private get url();
    read(): Promise<Record<string, TvSetting>>;
    command(commandId: string, params?: Record<string, unknown>): Promise<unknown>;
    readSources(): Promise<TvSource[]>;
    launchSource(sourceId: string): Promise<void>;
    private emitCommand;
    private openChannel;
    private parseFrame;
    private decodeMessage;
    private waitReply;
    private collectUpdates;
}
