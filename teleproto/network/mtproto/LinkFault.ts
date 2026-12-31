import { SecurityError } from "../../errors";

export interface FaultConsequences {
    endsSession?: boolean;
    sparesAddress?: boolean;
}

export class LinkFault extends SecurityError {
    readonly endsSession: boolean;
    readonly sparesAddress: boolean;

    constructor(message: string, { endsSession = false, sparesAddress = false }: FaultConsequences = {}) {
        super(message);
        this.endsSession = endsSession;
        this.sparesAddress = sparesAddress;
    }
}
