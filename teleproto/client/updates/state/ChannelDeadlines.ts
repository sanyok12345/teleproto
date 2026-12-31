import type { ChannelBox } from "./ChannelBox";

export class ChannelDeadlines {
    private readonly boxes = new Map<string, ChannelBox>();

    add(box: ChannelBox): void {
        this.boxes.set(box.channelId, box);
    }

    delete(channelId: string): void {
        this.boxes.delete(channelId);
    }

    clear(): void {
        this.boxes.clear();
    }

    takeDue(now: number): string[] {
        const due: string[] = [];
        for (const [channelId, box] of this.boxes) {
            const { deadline } = box;
            if (deadline <= now) {
                box.claim(now);
                due.push(channelId);
            }
            if (deadline <= now || deadline === Infinity) this.boxes.delete(channelId);
        }
        return due;
    }

    next(): number {
        let next = Infinity;
        for (const { deadline } of this.boxes.values()) next = Math.min(next, deadline);
        return next;
    }
}
