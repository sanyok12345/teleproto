export interface System {
    deviceModel(): string;
    systemVersion(): string;
    isDarwin(): boolean;
}
