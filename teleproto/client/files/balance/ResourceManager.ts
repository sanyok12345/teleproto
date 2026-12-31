import type { ResourceState } from "./ResourceState";

const QUICK_PART_MS = 1_000;
const SLOW_PART_MS = 2_000;
const CAREFUL_MS = 5_000;
const MOST_BYTES_PER_MS = (40 * 1024 * 1024) / 1_000;

export type ResourceMode = "baseline" | "greedy";

export interface ResourceConsumer {
    readonly resource: ResourceState;
    onResources(): void;
}

interface Node {
    consumer: ResourceConsumer;
    priority: number;
}

export class ResourceManager {
    private readonly nodes: Node[] = [];
    private scheduled = false;
    private extra = 0;
    private refusedAt = -Infinity;
    mostExtra = 0;

    constructor(
        public maxLimit: number,
        readonly mode: ResourceMode
    ) {}

    get growth(): number {
        return Math.min(this.extra, this.mostExtra);
    }

    get size() {
        return this.nodes.length;
    }

    register(consumer: ResourceConsumer, priority: number) {
        const rank = Math.abs(priority);
        const index =
            priority >= 0
                ? this.nodes.findIndex((node) => node.priority <= rank)
                : this.nodes.findIndex((node) => node.priority < rank);
        const node = { consumer, priority: rank };
        if (index < 0) this.nodes.push(node);
        else this.nodes.splice(index, 0, node);
        this.update();
    }

    unregister(consumer: ResourceConsumer) {
        const index = this.nodes.findIndex((node) => node.consumer === consumer);
        if (index >= 0) this.nodes.splice(index, 1);
        if (!this.nodes.length) this.extra = 0;
        this.update();
    }

    partCame(ms: number, bytes: number) {
        const isTooSmall = this.window < ms * MOST_BYTES_PER_MS;
        const isRefused = performance.now() - this.refusedAt < CAREFUL_MS;
        if (ms > SLOW_PART_MS) this.shrink(bytes);
        else if (ms < QUICK_PART_MS && isTooSmall && !isRefused) this.extra = Math.min(this.extra + bytes, this.mostExtra);
    }

    partRefused(bytes: number) {
        this.refusedAt = performance.now();
        this.shrink(bytes);
    }

    update() {
        if (this.scheduled) return;
        this.scheduled = true;
        queueMicrotask(() => {
            this.scheduled = false;
            this.loop();
        });
    }

    private get window(): number {
        return this.maxLimit + this.growth;
    }

    private shrink(bytes: number) {
        this.extra = Math.max(this.extra - bytes, 0);
    }

    private loop() {
        const { window } = this;
        let pool = window;
        for (const { consumer } of this.nodes) pool -= Math.max(0, consumer.resource.activeLimit);
        const granted = new Set<ResourceConsumer>();
        for (let next = this.next(); next; next = this.next()) {
            const { unitSize } = next.resource;
            if (unitSize > pool && pool < window) break;
            next.resource.limit += unitSize;
            pool -= unitSize;
            granted.add(next);
        }
        for (const consumer of granted) queueMicrotask(() => consumer.onResources());
    }

    private next(): ResourceConsumer | undefined {
        let best: Node | undefined;
        for (const node of this.nodes) {
            if (node.consumer.resource.estimatedExtra <= 0) continue;
            if (!best || this.comesBefore(node, best)) best = node;
        }
        return best?.consumer;
    }

    private comesBefore(node: Node, other: Node): boolean {
        const [a, b] = [node.consumer.resource, other.consumer.resource];
        if (this.mode === "greedy") return a.estimatedExtra < b.estimatedExtra;
        return node.priority === other.priority && a.activeLimit < b.activeLimit;
    }
}
