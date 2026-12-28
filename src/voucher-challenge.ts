import type {
    ChallengeFileInput,
    ChallengeInput,
    ChallengeResultInput,
    GetChallengeArgsInput,
    CommunityChallengeSetting
} from "./types.js";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { LocalCommunity } from "./types.js";

const defaultQuestion = "What is your voucher code?";

const defaultDescription =
    "Distribute unique voucher codes to specific authors. Each author gets their own voucher code that only works for them.";

const optionInputs = <NonNullable<ChallengeFileInput["optionInputs"]>>[
    {
        option: "question",
        label: "Question",
        default: defaultQuestion,
        description: "The question to ask for the voucher code.",
        placeholder: defaultQuestion
    },
    {
        option: "vouchers",
        label: "Available Vouchers",
        default: "",
        description: "Comma-separated list of voucher codes available for redemption",
        placeholder: "VOUCHER123,VOUCHER456,VOUCHER789",
        required: true
    },
    {
        option: "description",
        label: "Description",
        default: defaultDescription,
        description: "Custom description for the challenge that explains the voucher system.",
        placeholder: "Enter your exclusive access code"
    },
    {
        option: "invalidVoucherError",
        label: "Invalid Voucher Error",
        default: "Invalid voucher code.",
        description: "Error message shown when an invalid voucher code is entered.",
        placeholder: "Invalid voucher code."
    },
    {
        option: "alreadyRedeemedError",
        label: "Already Redeemed Error",
        default: "This voucher has already been redeemed by another author.",
        description: "Error message shown when a voucher has already been redeemed by someone else.",
        placeholder: "This voucher has already been redeemed by another author."
    }
];

const type: ChallengeInput["type"] = "text/plain";

const getStateFilePathForAddress = (community: LocalCommunity, communityAddress: string): string => {
    const challengeDataDir = path.join(community._pkc.dataPath!, "communities", `${communityAddress}-challenge-data`);
    return path.join(challengeDataDir, "voucher_redemption_states.json");
};

// Keyed by the community's signer address, which stays the same when the owner sets or removes a domain name.
const getVoucherStateFilePath = (community: LocalCommunity): string => getStateFilePathForAddress(community, community.signer.address);

const getModifiedTime = async (filePath: string): Promise<number | undefined> => {
    try {
        return (await fs.promises.stat(filePath)).mtimeMs;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
};

const readStateFile = async (filePath: string): Promise<Record<string, string> | undefined> => {
    try {
        const data = await fs.promises.readFile(filePath, "utf8");
        const parsed: unknown = JSON.parse(data);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
            Object.values(parsed).some((holder) => typeof holder !== "string" || !holder.trim())) {
            throw Error("Invalid redemption state");
        }
        return Object.fromEntries(Object.entries(parsed));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
};

// Older versions keyed the file by community.address. For a community with a domain name, the file for that name
// holds the redemptions made since the name was set, and the signer-keyed file can hold earlier ones. Merge the
// legacy file into the signer-keyed file so no redemption is lost; for a voucher in both, the newer file's binding
// wins. The legacy file is removed only after the merged state is saved, so an interrupted merge is redone next time.
const mergeLegacyStateFile = async (community: LocalCommunity): Promise<void> => {
    const filePath = getVoucherStateFilePath(community);
    const legacyFilePath = getStateFilePathForAddress(community, community.address);
    if (legacyFilePath === filePath) return;

    const legacyModifiedTime = await getModifiedTime(legacyFilePath);
    if (legacyModifiedTime === undefined) return;
    const legacyRedeemedVouchers = (await readStateFile(legacyFilePath)) ?? {};
    const modifiedTime = await getModifiedTime(filePath);
    const redeemedVouchers = (await readStateFile(filePath)) ?? {};

    const legacyIsNewer = modifiedTime === undefined || legacyModifiedTime > modifiedTime;
    await saveRedeemedVouchers(
        community,
        legacyIsNewer ? { ...redeemedVouchers, ...legacyRedeemedVouchers } : { ...legacyRedeemedVouchers, ...redeemedVouchers }
    );
    await fs.promises.rm(legacyFilePath, { force: true });
};

const loadRedeemedVouchers = async (community: LocalCommunity): Promise<Record<string, string>> => {
    await mergeLegacyStateFile(community);
    return (await readStateFile(getVoucherStateFilePath(community))) ?? {};
};

const saveRedeemedVouchers = async (community: LocalCommunity, redeemedVouchers: Record<string, string>): Promise<void> => {
    const filePath = getVoucherStateFilePath(community);
    const dir = path.dirname(filePath);

    await fs.promises.mkdir(dir, { recursive: true });
    // writeFile truncates its target first, so write a temp file in the same directory and rename it over the state
    // file. A crash or a full disk mid-write then leaves the previous state in place instead of an unparsable file.
    const tempFilePath = `${filePath}.${randomUUID()}.tmp`;
    try {
        await fs.promises.writeFile(tempFilePath, JSON.stringify(redeemedVouchers, null, 2), { flag: "wx", mode: 0o600 });
        await fs.promises.rename(tempFilePath, filePath);
    } catch (error) {
        await fs.promises.rm(tempFilePath, { force: true }).catch(() => undefined);
        throw error;
    }
};

// A redemption reads, checks and rewrites the whole state file, so redemptions for one file run one at a time.
// pkc-js runs a community in a single process, so an in-process queue covers every writer of the file.
const stateFileQueues = new Map<string, Promise<void>>();

const withStateFileLock = async <T>(filePath: string, task: () => Promise<T>): Promise<T> => {
    const previous = stateFileQueues.get(filePath) ?? Promise.resolve();
    const result = previous.then(task);
    const settled = result.then(
        () => undefined,
        () => undefined
    );
    stateFileQueues.set(filePath, settled);
    try {
        return await result;
    } finally {
        if (stateFileQueues.get(filePath) === settled) stateFileQueues.delete(filePath);
    }
};

// A name counts as the author's only when the node resolves author names and the name resolves to the author's public
// key. A failed resolution counts as no match.
const authorNameResolvesTo = async (community: LocalCommunity, name: string, publicKey: string): Promise<boolean> => {
    if (!name.includes(".") || !community._pkc.resolveAuthorNames) return false;
    try {
        const { resolvedAuthorName } = await community._pkc.resolveAuthorName({ name, cache: { maxAge: 0 } });
        return resolvedAuthorName === publicKey;
    } catch {
        return false;
    }
};

type Redemption = "new" | "owned" | "denied";

// Serialize the read, compare and atomic write, including for answers submitted long after issue.
const redeemVoucher = async (community: LocalCommunity, voucher: string, publicKey: string): Promise<Redemption> => {
    const bind = (verifiedName?: string): Promise<Redemption | { holder: string }> =>
        withStateFileLock(getVoucherStateFilePath(community), async () => {
            const state = await loadRedeemedVouchers(community);
            const holder = Object.hasOwn(state, voucher) ? state[voucher] : undefined;
            if (holder === publicKey) return "owned";
            if (holder && holder !== verifiedName) return { holder };
            await saveRedeemedVouchers(community, { ...state, [voucher]: publicKey });
            return holder ? "owned" : "new";
        });

    const current = await bind();
    if (typeof current === "string") return current;

    // Legacy files used names. Never grant access based on a claimed name alone. Resolve outside
    // the queue, then compare again while holding the lock so concurrent rebindings are respected.
    if (!(await authorNameResolvesTo(community, current.holder, publicKey))) return "denied";
    const rebound = await bind(current.holder);
    return typeof rebound === "string" ? rebound : "denied";
};

// pkc-js does not apply the defaults declared in optionInputs, so an unset question falls back here.
const getQuestion = (challengeSettings: CommunityChallengeSetting): string => challengeSettings?.options?.question || defaultQuestion;

// Throws when the `vouchers` option holds no usable voucher code.
const parseVouchers = (challengeSettings: CommunityChallengeSetting): string[] => {
    const vouchersString: unknown = challengeSettings?.options?.vouchers;
    if (!vouchersString || typeof vouchersString !== "string") {
        throw Error("No vouchers configured");
    }

    const availableVouchers = vouchersString
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
    if (availableVouchers.length === 0) {
        throw Error("No valid vouchers configured");
    }
    return availableVouchers;
};

// pkc-js no longer passes `challengeSettings` to the hooks (pkc-js#651), so the factory binds it.
const getChallenge = async ({
    challengeSettings,
    challengeRequestMessage,
    challengeIndex,
    log,
    community
}: GetChallengeArgsInput & { challengeSettings: CommunityChallengeSetting }): Promise<ChallengeInput | ChallengeResultInput> => {
    const availableVouchers = parseVouchers(challengeSettings);

    const invalidVoucherError = challengeSettings?.options?.invalidVoucherError || "Invalid voucher code.";
    const alreadyRedeemedError =
        challengeSettings?.options?.alreadyRedeemedError || "This voucher has already been redeemed by another author.";

    const getAuthor = () => {
        return (
            challengeRequestMessage?.comment?.author ||
            challengeRequestMessage?.vote?.author ||
            challengeRequestMessage?.commentEdit?.author ||
            challengeRequestMessage?.commentModeration?.author ||
            challengeRequestMessage?.communityEdit?.author
        );
    };

    const author = getAuthor();
    const authorAddress = author?.address;
    if (!authorAddress) {
        throw Error("No author address found");
    }
    // pkc-js sets author.address to the author's domain name when they have one, else to their public key.
    // Vouchers are bound to the public key, which stays the same when the author sets or removes a name.
    const authorKey = author.publicKey || (authorAddress.includes(".") ? undefined : authorAddress);
    if (!authorKey) {
        log("Missing author public key");
        throw Error("No author public key");
    }

    // Checks the answer against the state file as it is at answer time, not when the challenge was requested,
    // because pkc-js can hold a pending challenge for minutes while other authors redeem vouchers.
    const verifyVoucher = async (answer: string): Promise<ChallengeResultInput> => {
        const index = availableVouchers.indexOf(answer);
        if (index < 0) {
            log("Rejected invalid voucher");
            return {
                success: false,
                error: invalidVoucherError
            };
        }

        let redemption: Redemption;
        try {
            redemption = await redeemVoucher(community, answer, authorKey);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | null)?.code;
            const suffix = typeof code === "string" && /^E[A-Z0-9_]{1,39}$/.test(code) ? ` (${code})` : "";
            const message = `Voucher state unavailable${suffix}`;
            log(message);
            throw Error(message);
        }
        if (redemption === "new") log(`Redeemed voucher at index ${index}`);
        if (redemption === "denied") {
            log(`Rejected voucher at index ${index} already held by another author`);
            return {
                success: false,
                error: alreadyRedeemedError
            };
        }

        return {
            success: true
        };
    };

    const challengeAnswer = challengeRequestMessage?.challengeAnswers?.[challengeIndex];

    if (challengeAnswer === undefined) {
        return {
            challenge: getQuestion(challengeSettings),
            verify: verifyVoucher,
            type
        };
    }

    return verifyVoucher(challengeAnswer);
};

function ChallengeFileFactory({ challengeSettings }: {
    challengeSettings: CommunityChallengeSetting;
    log: GetChallengeArgsInput["log"];
}): ChallengeFileInput {
    const challenge = getQuestion(challengeSettings);
    const description = challengeSettings?.options?.description || defaultDescription;

    return {
        getChallenge: (args) => getChallenge({ ...args, challengeSettings }),
        // pkc-js only checks that `vouchers` is present; an empty list would otherwise fail every publication.
        validateChallengeSettings: ({ log }) => {
            try {
                parseVouchers(challengeSettings);
            } catch (error) {
                log("Invalid voucher configuration");
                throw error;
            }
        },
        optionInputs,
        type,
        challenge,
        description
    };
}

export default ChallengeFileFactory;
