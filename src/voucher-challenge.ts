import type {
    ChallengeFileInput,
    ChallengeInput,
    ChallengeResultInput,
    GetChallengeArgsInput,
    CommunityChallengeSetting
} from "./types.js";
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

const getVoucherStateFilePath = (community: LocalCommunity): string => {
    const challengeDataDir = path.join(community._pkc.dataPath!, "communities", `${community.address}-challenge-data`);
    return path.join(challengeDataDir, "voucher_redemption_states.json");
};

const loadRedeemedVouchers = async (community: LocalCommunity): Promise<Record<string, string>> => {
    const filePath = getVoucherStateFilePath(community);

    try {
        const data = await fs.promises.readFile(filePath, "utf8");
        return JSON.parse(data);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            const dir = path.dirname(filePath);
            await fs.promises.mkdir(dir, { recursive: true });
            await fs.promises.writeFile(filePath, JSON.stringify({}, null, 2));
            return {};
        }
        throw error;
    }
};

const saveRedeemedVouchers = async (community: LocalCommunity, redeemedVouchers: Record<string, string>): Promise<void> => {
    const filePath = getVoucherStateFilePath(community);
    const dir = path.dirname(filePath);

    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(filePath, JSON.stringify(redeemedVouchers, null, 2));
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
    community
}: GetChallengeArgsInput & { challengeSettings: CommunityChallengeSetting }): Promise<ChallengeInput | ChallengeResultInput> => {
    const availableVouchers = parseVouchers(challengeSettings);

    const redeemedVouchers = await loadRedeemedVouchers(community);

    const invalidVoucherError = challengeSettings?.options?.invalidVoucherError || "Invalid voucher code.";
    const alreadyRedeemedError =
        challengeSettings?.options?.alreadyRedeemedError || "This voucher has already been redeemed by another author.";

    const getAuthorAddress = (): string | undefined => {
        return (
            challengeRequestMessage?.comment?.author?.address ||
            challengeRequestMessage?.vote?.author?.address ||
            challengeRequestMessage?.commentEdit?.author?.address ||
            challengeRequestMessage?.commentModeration?.author?.address ||
            challengeRequestMessage?.communityEdit?.author?.address
        );
    };

    const authorAddress = getAuthorAddress();
    if (!authorAddress) {
        throw Error("No author address found");
    }

    const challengeAnswer = challengeRequestMessage?.challengeAnswers?.[challengeIndex];

    if (challengeAnswer === undefined) {
        return {
            challenge: getQuestion(challengeSettings),
            verify: async (_answer: string): Promise<ChallengeResultInput> => {
                if (!availableVouchers.includes(_answer)) {
                    return {
                        success: false,
                        error: invalidVoucherError
                    };
                }

                if (redeemedVouchers[_answer] && redeemedVouchers[_answer] !== authorAddress) {
                    return {
                        success: false,
                        error: alreadyRedeemedError
                    };
                }

                if (redeemedVouchers[_answer] === authorAddress) {
                    return {
                        success: true
                    };
                }

                redeemedVouchers[_answer] = authorAddress;
                await saveRedeemedVouchers(community, redeemedVouchers);

                return {
                    success: true
                };
            },
            type
        };
    }

    if (!availableVouchers.includes(challengeAnswer)) {
        return {
            success: false,
            error: invalidVoucherError
        };
    }

    if (redeemedVouchers[challengeAnswer] && redeemedVouchers[challengeAnswer] !== authorAddress) {
        return {
            success: false,
            error: alreadyRedeemedError
        };
    }

    if (redeemedVouchers[challengeAnswer] !== authorAddress) {
        redeemedVouchers[challengeAnswer] = authorAddress;
        await saveRedeemedVouchers(community, redeemedVouchers);
    }

    return {
        success: true
    };
};

function ChallengeFileFactory({ challengeSettings }: { challengeSettings: CommunityChallengeSetting }): ChallengeFileInput {
    const challenge = getQuestion(challengeSettings);
    const description = challengeSettings?.options?.description || defaultDescription;

    return {
        getChallenge: (args) => getChallenge({ ...args, challengeSettings }),
        // pkc-js only checks that `vouchers` is present; an empty list would otherwise fail every publication.
        validateChallengeSettings: () => {
            parseVouchers(challengeSettings);
        },
        optionInputs,
        type,
        challenge,
        description
    };
}

export default ChallengeFileFactory;
