export type {
  ChallengeFileInput,
  ChallengeInput,
  ChallengeResultInput,
  GetChallengeArgsInput,
  ValidateChallengeSettingsArgsInput,
  CommunityChallengeSetting
} from "@pkcprotocol/pkc-js/challenges";

import type { GetChallengeArgsInput } from "@pkcprotocol/pkc-js/challenges";

export type LocalCommunity = GetChallengeArgsInput["community"];
