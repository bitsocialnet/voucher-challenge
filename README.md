# @bitsocial/voucher-challenge

Standalone voucher challenge extracted from `plebbit-js`, packaged with independent dependencies.

## How it works

Community owners configure a list of voucher codes on their community. When a user publishes for the first time, they are prompted to enter a voucher code. Once redeemed, the voucher becomes permanently bound to the author's public key (`author.publicKey`), so it keeps working when the author sets or removes a domain name — that author can continue using the same voucher for future publications (posts, replies, votes), but no other author can claim it. This prevents voucher sharing across different users.

A voucher redeemed with an older version of this challenge may be bound to a domain name, because those versions stored `author.address`. When the node resolves author names (`resolveAuthorNames`, on by default), only the author whose public key the name resolves to can use it, whether or not they still publish with the name, and their first use moves it to that key. If name resolution is disabled or fails, a name-bound voucher remains reserved and cannot be used until ownership can be verified. Enable resolution and have the owner redeem it again. If the name no longer belongs to them, retire the old code and issue a new one privately after verifying the owner. Never copy a claimed name into a key binding.

The request logger records first redemptions and conflicts by list index, invalid answers and state failures. Messages omit voucher codes, answers, filesystem paths and publication data.

## Upgrading an existing community

Before changing or removing the community name, back up the challenge data and complete a voucher check with a configured code under the current name. Just opening a challenge or entering an invalid code does not start migration. The first check merges `communities/<current-address>-challenge-data/voucher_redemption_states.json` into the file under the community signer address. For conflicting codes the more recently modified file wins. The old file is removed after saving the merged state. Confirm the signer file exists and the old file is gone before renaming.

If the name has already changed, pause redemptions. The challenge cannot infer which previous names belonged to this signer. Back up both files and verify that the old folder belongs to the same community. If you still control the old name, temporarily restore it on that community and complete the check above. Otherwise reconcile the old bindings with the signer file offline, preserving both sets of codes. Retire any disputed codes and reissue them privately after verifying the holders. Keep the files private because they contain the codes themselves.

## Requirements

- Node.js `>=22.19.0`
- ESM-only environment

## Install

### With bitsocial-cli

```bash
bitsocial challenge install @bitsocial/voucher-challenge
```

Edit your community to use the challenge:

```bash
bitsocial community edit your-community.bso \
  '--settings.challenges[0].name' @bitsocial/voucher-challenge \
  '--settings.challenges[0].options.vouchers' 'VOUCHER1,VOUCHER2,VOUCHER3'
```

### With pkc-js over RPC

If your RPC server is already running, first install the challenge on the server:

```bash
bitsocial challenge install @bitsocial/voucher-challenge
```

Then from your RPC client, connect and set the challenge on your community by name — no npm install or challenge registration needed on the client side:

```ts
import PKC from "@pkcprotocol/pkc-js";

const pkc = await PKC({
  pkcRpcClientsOptions: ["ws://localhost:9138"]
});

const community = await pkc.createCommunity({ address: "your-community-address.bso" });

await community.edit({
  settings: {
    challenges: [
      {
        name: "@bitsocial/voucher-challenge",
        options: {
          vouchers: "VOUCHER1,VOUCHER2,VOUCHER3"
        }
      }
    ]
  }
});
```

### With pkc-js (TypeScript)

If you are running your own node locally without connecting over RPC, you can install via npm and register the challenge manually:

```bash
npm install @bitsocial/voucher-challenge
```

```ts
import PKC from "@pkcprotocol/pkc-js";
import { voucherChallenge } from "@bitsocial/voucher-challenge";

PKC.challenges["@bitsocial/voucher-challenge"] = voucherChallenge;
```

Then set the challenge on your community:

```ts
await community.edit({
  settings: {
    challenges: [
      {
        name: "@bitsocial/voucher-challenge",
        options: {
          vouchers: "VOUCHER1,VOUCHER2,VOUCHER3"
        }
      }
    ]
  }
});
```

## Challenge Options

All option values must be strings.

| Option | Default | Description |
|--------|---------|-------------|
| `question` | `"What is your voucher code?"` | The interactive prompt the user is asked to type an answer to |
| `vouchers` | *(required)* | Comma-separated list of voucher codes |
| `description` | — | Informational text shown in the UI explaining what the challenge is about |
| `invalidVoucherError` | Default message | Error shown for invalid voucher codes |
| `alreadyRedeemedError` | Default message | Error shown when a voucher is already redeemed by another author |

## Scripts

```bash
npm run typecheck
npm run build
npm test
```

## Development

For development with pkc-js 0.0.194, use Node 22.23.5+ on 22.x or 24.22.3+ on 24.x.
