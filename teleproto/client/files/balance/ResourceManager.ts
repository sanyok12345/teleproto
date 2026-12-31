import type { ResourceState } from "./ResourceState";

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

    constructor(
        public maxLimit: number,
        readonly mode: ResourceMode
    ) {}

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
        this.update();
    }

    update() {
        if (this.scheduled) return;
        this.scheduled = true;
        queueMicrotask(() => {
            this.scheduled = false;
            this.loop();
        });
    }

    private loop() {
        let pool = this.maxLimit;
        for (const { consumer } of this.nodes) pool -= Math.max(0, consumer.resource.activeLimit);
        const granted = new Set<ResourceConsumer>();
        for (let next = this.next(); next; next = this.next()) {
            const { unitSize } = next.resource;
            if (unitSize > pool && pool < this.maxLimit) break;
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
