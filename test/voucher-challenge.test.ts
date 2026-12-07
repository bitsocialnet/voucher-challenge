import Logger from "@pkcprotocol/pkc-logger";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { voucherChallenge } from "../src/index.js";
import type { ChallengeInput, ChallengeResultInput, GetChallengeArgsInput, ValidateChallengeSettingsArgsInput } from "../src/types.js";
import * as remeda from "remeda";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";

const log = Logger({ namespace: "voucher-challenge:test" });

describe("voucher challenge", () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = path.join(tmpdir(), "pkc-test-" + Math.random().toString(36));
    });

    afterEach(async () => {
        if (tempDir && fs.existsSync(tempDir)) {
            await fs.promises.rm(tempDir, { recursive: true });
        }
    });

    interface ChallengeRequestOverrides {
        publication?: Record<string, unknown>;
        challengeAnswers?: Record<string, string>;
        [key: string]: unknown;
    }

    interface VoucherOptions {
        question?: string;
        vouchers?: string;
        invalidVoucherError?: string;
        alreadyRedeemedError?: string;
    }

    const createChallengeRequestMessage = (overrides: ChallengeRequestOverrides = {}) => {
        const defaultPublication = {
            author: {
                address: "12D3test123"
            },
            content: "test content",
            timestamp: 1234567890,
            communityAddress: "communityAddress"
        };

        return {
            comment: {
                ...defaultPublication,
                ...(overrides.publication || {})
            },
            ...(remeda.omit(overrides, ["publication"]) || {})
        };
    };

    const createCommunity = (options: VoucherOptions = {}) => {
        const defaultOptions: VoucherOptions = {
            question: "What is your voucher code?",
            vouchers: "VOUCHER1,VOUCHER2,VOUCHER3"
        };

        return {
            address: "test-community-address",
            _pkc: {
                dataPath: tempDir
            },
            settings: {
                challenges: [
                    {
                        name: "@bitsocial/voucher-challenge",
                        options: {
                            ...defaultOptions,
                            ...options
                        }
                    }
                ]
            }
        };
    };

    const getChallengeArgs = (
        community: ReturnType<typeof createCommunity>,
        challengeRequestMessage: ReturnType<typeof createChallengeRequestMessage>,
        challengeIndex = 0
    ): GetChallengeArgsInput => ({
        challengeRequestMessage: challengeRequestMessage as unknown as GetChallengeArgsInput["challengeRequestMessage"],
        challengeIndex,
        community: community as unknown as GetChallengeArgsInput["community"],
        log
    });

    const isChallengeInput = (result: ChallengeInput | ChallengeResultInput): result is ChallengeInput => {
        return "challenge" in result;
    };

    describe("basic functionality", () => {
        it("voucher challenge factory is a function", () => {
            expect(voucherChallenge).to.be.a("function");
        });

        it("creates voucher challenge with default options", () => {
            const challenge = voucherChallenge({ challengeSettings: {} } as Parameters<typeof voucherChallenge>[0]);
            expect(challenge.getChallenge).to.be.a("function");
            expect(challenge.optionInputs).to.be.an("array");
            expect(challenge.type).to.equal("text/plain");
        });

        it("has correct option inputs", () => {
            const challenge = voucherChallenge({ challengeSettings: {} } as Parameters<typeof voucherChallenge>[0]);
            const optionNames = challenge.optionInputs!.map((opt) => opt.option);
            expect(optionNames).to.include("question");
            expect(optionNames).to.include("vouchers");
            expect(optionNames).to.include("description");
            expect(optionNames).to.include("invalidVoucherError");
            expect(optionNames).to.include("alreadyRedeemedError");
        });
    });

    describe("challenge verification", () => {
        it("accepts valid voucher codes", async () => {
            const community = createCommunity();
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                const verification = await result.verify!("VOUCHER1");
                expect(verification.success).to.be.true;
            }
        });

        it("rejects invalid voucher codes", async () => {
            const community = createCommunity();
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                const verification = await result.verify!("INVALID_VOUCHER");
                expect(verification.success).to.be.false;
                if (verification.success === false) {
                    expect(verification.error).to.equal("Invalid voucher code.");
                }
            }
        });

        it("allows same author to reuse their voucher", async () => {
            const community = createCommunity();
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                // First use
                const verification1 = await result.verify!("VOUCHER1");
                expect(verification1.success).to.be.true;

                // Second use by same author
                const verification2 = await result.verify!("VOUCHER1");
                expect(verification2.success).to.be.true;
            }
        });

        it("rejects voucher already redeemed by different author", async () => {
            const community = createCommunity();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            // First author redeems voucher
            const challengeRequestMessage1 = createChallengeRequestMessage({
                publication: { author: { address: "author1" } }
            });

            const result1 = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage1));

            expect(isChallengeInput(result1)).to.be.true;
            if (isChallengeInput(result1)) {
                const verification1 = await result1.verify!("VOUCHER1");
                expect(verification1.success).to.be.true;
            }

            // Second author tries to use same voucher
            const challengeRequestMessage2 = createChallengeRequestMessage({
                publication: { author: { address: "author2" } }
            });

            const result2 = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage2));

            expect(isChallengeInput(result2)).to.be.true;
            if (isChallengeInput(result2)) {
                const verification2 = await result2.verify!("VOUCHER1");
                expect(verification2.success).to.be.false;
                if (verification2.success === false) {
                    expect(verification2.error).to.equal("This voucher has already been redeemed by another author.");
                }
            }
        });

        it("handles pre-answered challenges correctly", async () => {
            const community = createCommunity();
            const challengeRequestMessage = createChallengeRequestMessage({
                challengeAnswers: { "0": "VOUCHER1" }
            });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.false;
            expect((result as ChallengeResultInput).success).to.be.true;
        });

        it("rejects pre-answered challenges with invalid voucher", async () => {
            const community = createCommunity();
            const challengeRequestMessage = createChallengeRequestMessage({
                challengeAnswers: { "0": "INVALID_VOUCHER" }
            });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.false;
            const challengeResult = result as ChallengeResultInput;
            expect(challengeResult.success).to.be.false;
            if (challengeResult.success === false) {
                expect(challengeResult.error).to.equal("Invalid voucher code.");
            }
        });
    });

    describe("custom error messages", () => {
        it("uses custom invalid voucher error message", async () => {
            const community = createCommunity({
                invalidVoucherError: "Custom invalid code message"
            });
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                const verification = await result.verify!("INVALID_VOUCHER");
                expect(verification.success).to.be.false;
                if (verification.success === false) {
                    expect(verification.error).to.equal("Custom invalid code message");
                }
            }
        });

        it("uses custom already redeemed error message", async () => {
            const community = createCommunity({
                alreadyRedeemedError: "Custom already used message"
            });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            // First author redeems voucher
            const challengeRequestMessage1 = createChallengeRequestMessage({
                publication: { author: { address: "author1" } }
            });

            const result1 = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage1));

            if (isChallengeInput(result1)) {
                await result1.verify!("VOUCHER1");
            }

            // Second author tries same voucher
            const challengeRequestMessage2 = createChallengeRequestMessage({
                publication: { author: { address: "author2" } }
            });

            const result2 = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage2));

            expect(isChallengeInput(result2)).to.be.true;
            if (isChallengeInput(result2)) {
                const verification = await result2.verify!("VOUCHER1");
                expect(verification.success).to.be.false;
                if (verification.success === false) {
                    expect(verification.error).to.equal("Custom already used message");
                }
            }
        });
    });

    describe("file persistence", () => {
        it("persists voucher redemptions to file", async () => {
            const community = createCommunity();
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            if (isChallengeInput(result)) {
                await result.verify!("VOUCHER1");
            }

            // Check that state file was created
            const stateFilePath = path.join(
                tempDir,
                "communities",
                `${community.address}-challenge-data`,
                "voucher_redemption_states.json"
            );

            expect(fs.existsSync(stateFilePath)).to.be.true;

            const stateData = JSON.parse(fs.readFileSync(stateFilePath, "utf8"));
            expect(stateData).to.have.property("VOUCHER1");
            expect(stateData.VOUCHER1).to.equal("12D3test123");
        });

        it("loads existing redemption state from file", async () => {
            const community = createCommunity();

            // Create state file manually
            const stateDir = path.join(tempDir, "communities", `${community.address}-challenge-data`);
            const stateFilePath = path.join(stateDir, "voucher_redemption_states.json");

            await fs.promises.mkdir(stateDir, { recursive: true });
            await fs.promises.writeFile(
                stateFilePath,
                JSON.stringify({
                    VOUCHER1: "existing_author"
                })
            );

            // Try to use already redeemed voucher
            const challengeRequestMessage = createChallengeRequestMessage({
                publication: { author: { address: "different_author" } }
            });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                const verification = await result.verify!("VOUCHER1");
                expect(verification.success).to.be.false;
                if (verification.success === false) {
                    expect(verification.error).to.equal("This voucher has already been redeemed by another author.");
                }
            }
        });
    });

    describe("challengeSettings binding (pkc-js#651)", () => {
        it("uses the challengeSettings given to the factory when the hook args carry none", async () => {
            const community = createCommunity({ question: "Custom question?", vouchers: "BOUND1" });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const args = getChallengeArgs(community, createChallengeRequestMessage());
            expect(args).to.not.have.property("challengeSettings");

            const result = await challengeFile.getChallenge(args);
            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                expect(result.challenge).to.equal("Custom question?");
                expect((await result.verify!("BOUND1")).success).to.be.true;
            }
        });

        it("keeps the settings of the factory call when the community is edited afterwards", async () => {
            const community = createCommunity({ vouchers: "OLD1" });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);
            const editedCommunity = createCommunity({ vouchers: "NEW1" });

            const result = await challengeFile.getChallenge(
                getChallengeArgs(editedCommunity, createChallengeRequestMessage({ challengeAnswers: { "0": "OLD1" } }))
            );
            expect(result).to.deep.equal({ success: true });
        });
    });

    describe("default question", () => {
        const withoutQuestion = () => {
            const community = createCommunity();
            delete community.settings.challenges[0]!.options.question;
            return community;
        };

        it("falls back to the default question when the option is unset", async () => {
            const community = withoutQuestion();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);
            expect(challengeFile.challenge).to.equal("What is your voucher code?");

            const result = await challengeFile.getChallenge(getChallengeArgs(community, createChallengeRequestMessage()));
            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                expect(result.challenge).to.equal("What is your voucher code?");
                expect((await result.verify!("VOUCHER1")).success).to.be.true;
            }
        });

        it("accepts a pre-answered voucher when the question option is unset", async () => {
            const community = withoutQuestion();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(
                getChallengeArgs(community, createChallengeRequestMessage({ challengeAnswers: { "0": "VOUCHER1" } }))
            );
            expect(result).to.deep.equal({ success: true });
        });
    });

    describe("validateChallengeSettings", () => {
        const validate = (vouchers: unknown) => {
            const community = createCommunity({ vouchers: vouchers as string });
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);
            expect(challengeFile.validateChallengeSettings).to.be.a("function");
            // pkc-js passes no `challengeSettings` here either; the factory binds it.
            const args: ValidateChallengeSettingsArgsInput = {
                community: community as unknown as ValidateChallengeSettingsArgsInput["community"],
                challengeIndex: 0,
                log
            };
            return challengeFile.validateChallengeSettings!(args);
        };

        it("accepts a valid voucher list", () => {
            expect(() => validate("VOUCHER1, VOUCHER2")).to.not.throw();
        });

        it("rejects an empty voucher list", () => {
            expect(() => validate("")).to.throw("No vouchers configured");
        });

        it("rejects a voucher list with only separators and whitespace", () => {
            expect(() => validate(" , ,, ")).to.throw("No valid vouchers configured");
        });

        it("rejects a non-string voucher list", () => {
            expect(() => validate(["VOUCHER1"])).to.throw("No vouchers configured");
        });
    });

    describe("edge cases", () => {
        it("throws error when no vouchers configured", async () => {
            const community = createCommunity({ vouchers: "" });
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            await expect(
                challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage))
            ).rejects.toThrow("No vouchers configured");
        });

        it("handles whitespace in voucher list", async () => {
            const community = createCommunity({
                vouchers: " VOUCHER1 , VOUCHER2 , VOUCHER3 "
            });
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                const verification = await result.verify!("VOUCHER2");
                expect(verification.success).to.be.true;
            }
        });

        it("filters out empty voucher codes", async () => {
            const community = createCommunity({
                vouchers: "VOUCHER1,,VOUCHER2,"
            });
            const challengeRequestMessage = createChallengeRequestMessage();
            const challengeFile = voucherChallenge({ challengeSettings: community.settings.challenges[0] } as Parameters<typeof voucherChallenge>[0]);

            const result = await challengeFile.getChallenge(getChallengeArgs(community, challengeRequestMessage));

            expect(isChallengeInput(result)).to.be.true;
            if (isChallengeInput(result)) {
                const verification1 = await result.verify!("VOUCHER1");
                expect(verification1.success).to.be.true;

                const verification2 = await result.verify!("VOUCHER2");
                expect(verification2.success).to.be.true;
            }
        });
    });
});
