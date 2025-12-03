


import CML from "@dcspark/cardano-multiplatform-lib-nodejs";
import bip39 from 'bip39';
import { Buffer } from "node:buffer";
import { readFileSync, writeFileSync } from "node:fs";
import { Koios } from "@lucid-evolution/lucid";

// ==================================
//         START CONFIG
// ==================================

/**
 * Avoid rollbacks by waiting for a few confirmations
 * 3 should be enough
 */
const minConfirmations = 3; // ~60s
const chunkSize = 2; // how many addresses to include in one transaction
const ourDerivation = getFirstAddress();
console.log(`Sending out of ${ourDerivation.address.to_address().to_bech32()}`);
const initialUTXO = generateInitialUtxo({
    txHash: "552644d8aca843a1b4b942c231c80e52575758a8f030e49ddeb4e11799f012cd",
    index: 0,
}, {
    ada: 601009_754144n,
    token: 100n,
});

// ==================================
//         END CONFIG
// ==================================

/** Dry run which simulates submitting transactions to the network for debugging purposes */
const isDry = Deno.args.includes("--dry");
if (!isDry) {
    const shouldProceed = confirm("You are not in dry mode, and transactions will be submitting to the real blockchain.\n Are you sure you want to proceed?");
    if (!shouldProceed) {
        Deno.exit(0);
    }
}

/**
 * API for querying the Cardano network
 */
const KOIOS_URL = Deno.env.get("KOIOS_URL")!;
const koios = new Koios(KOIOS_URL);

function getFirstAddress() {
    /**
     * CRITICAL: never share this recovery phrase
    */
    const baseWords = Deno.env.get("MNEMONIC")!;

    const rootKey = CML.Bip32PrivateKey.from_bip39_entropy(
        Buffer.from(
            bip39.mnemonicToEntropy(baseWords),
            'hex'
        ),
        Buffer.from('')
    );

    const accountKey = rootKey.derive(1852 + 0x80000000).derive(1815 + 0x80000000).derive(0 + 0x80000000);
    const firstStakingKey = accountKey.derive(2).derive(0);
    const firstStakingCred = CML.Credential.new_pub_key(firstStakingKey.to_public().to_raw_key().hash());
    const firstAddressKey = accountKey.derive(0).derive(0);
    const firstAddressCred = CML.Credential.new_pub_key(firstAddressKey.to_public().to_raw_key().hash());
    const firstAddress = CML.BaseAddress.new(Number(CML.NetworkId.mainnet().network()), firstAddressCred, firstStakingCred);
    return { address: firstAddress, key: firstAddressKey };
}
function generateInitialUtxo(
    input: {
        txHash: string,
        index: number,
    },
    output: {
        ada: bigint,
        token: bigint,
    }
) {
    return {
        input: CML.TransactionInput.new(
            CML.TransactionHash.from_hex(input.txHash),
            BigInt(input.index)
        ),
        output: CML.TransactionOutput.new(
            ourDerivation.address.to_address(),
            CML.Value.new(output.ada, generateNightAmount(output.token))
        ),
    };
}

/**
 * Get addresses we've already sent to
 */
function loadSuccess() {
    const csvContent = readFileSync("result.csv", "utf-8").trim();
    const result = new Set(csvContent
        .split("\n")
        .map(line => {
            const [address] = line.split(",");
            return address.trim();
        }));
    result.delete(""); // delete any stray empty lines
    return result;
}
const handledAddresses = loadSuccess();
console.log(`Already sent to ${handledAddresses.size} targets`);

/**
 * Get addresses we haven't sent to yet
 */
function loadPending() {
    const csvContent = readFileSync("target.csv", "utf-8").trim();
    const targets: { address: string, token: bigint }[] = csvContent
    .split("\n")
    .map(line => {
        const [address, token] = line.split(",");
        return { address: address.trim(), token: BigInt(token.trim()) };
    });
    // remove any addresses we've already sent to
    return targets.filter(target => !handledAddresses.has(target.address));
}
const targets = loadPending();

console.log(`Loaded ${targets.length} new targets`);

// network parameters for the config come from the Cardano genesis config
// you can get the current configs from Koios: console.log(await koios.getProtocolParameters())
const coins_per_utxo_byte = 4310n;
const configBuilder = CML.TransactionBuilderConfigBuilder.new()
    .fee_algo(CML.LinearFee.new(BigInt(44), BigInt(155381), BigInt(15)))
    .coins_per_utxo_byte(coins_per_utxo_byte)
    .pool_deposit(500000000n)
    .key_deposit(2000000n)
    .max_value_size(5000)
    .max_tx_size(16384)
    .ex_unit_prices(CML.ExUnitPrices.new(
        CML.Rational.new(BigInt(577), BigInt(10_000)),
        CML.Rational.new(BigInt(721), BigInt(10_000_000)),
    ))
    .cost_models(CML.CostModels.from_json("{}")) // ignore cost model since we're not using smart contracts anyway
    .collateral_percentage(150)
    .max_collateral_inputs(3);
const config = configBuilder.build();

function generateNightAmount(amount: bigint): CML.MultiAsset {
    // based on https://adastat.net/tokens/0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa4e49474854

    const nightAsset = CML.MapAssetNameToCoin.new();
    nightAsset.insert(
        CML.AssetName.from_hex("4e49474854"), // "NIGHT" as hex
        amount
    );
    const initialBalance = CML.MultiAsset.new();
    initialBalance.insert_assets(
        CML.ScriptHash.from_hex("0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa"),
        nightAsset
    );
    return initialBalance;
};

let nextUtxoToSpend = initialUTXO;

/**
 * Split a large array into chunks
 */
function chunkArray<T>(arr: T[], chunkSize: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < arr.length; i += chunkSize) {
        result.push(arr.slice(i, i + chunkSize));
    }
    return result;
}

for (const chunk of chunkArray(targets, chunkSize)) {
    const txBuilder = CML.TransactionBuilder.new(config);
    txBuilder.add_input(
        CML.SingleInputBuilder.new(
            nextUtxoToSpend.input,
            nextUtxoToSpend.output,
        ).payment_key()
    );
    // stuff many recipients into the tx
    for (const target of chunk) {
        txBuilder.add_output(
            CML.TransactionOutputBuilder
                .new()
                .with_address(CML.Address.from_bech32(target.address))
                .next()
                .with_asset_and_min_required_coin(generateNightAmount(target.token), coins_per_utxo_byte)
                .build()
            );
    }
    const signedTxBuilder = txBuilder.build(
        CML.ChangeSelectionAlgo.Default,
        ourDerivation.address.to_address(),
    );
    signedTxBuilder.add_vkey(
        CML.make_vkey_witness(
            CML.hash_transaction(signedTxBuilder.body()),
            ourDerivation.key.to_raw_key(),
        )
    );
    const tx = signedTxBuilder.build_checked();

    /**
     * we need to figure out how much ADA/night we have left after sending this batch
     * we get this by extracting what our change was after all is said and done
     */
    const getChangeOutput = (() => {
        const finalOutputs = tx.body().outputs();
        const ourAddressFormatted = ourDerivation.address.to_address().to_bech32();
        // the change *should* always be the last entry, but we scan outputs just in case
        for (let i = finalOutputs.len()-1; i >= 0; i--) {
            const output = finalOutputs.get(i);
            if (output.address().to_bech32() === ourAddressFormatted) {
                return {
                    output: output,
                    index: i,
                };
            }
        }
        // this *could* happen if we send out exactly the amount of tokens we own
        // but this should never happen in our specific case
        throw new Error("No change output found");
    });
    const changeOutput = getChangeOutput();
    const txHash = CML.hash_transaction(tx.body());
    nextUtxoToSpend = {
        input: CML.TransactionInput.new(
            txHash,
            BigInt(changeOutput.index)
        ),
        output: changeOutput.output,
    };
    
    // wait for 3 confirmations to avoid rollbacks
    const txHashString = txHash.to_hex();
    const explorerUrl = `https://beta.cexplorer.io/tx/${txHashString}`;

    console.log(txHashString);
    if (!isDry) {
        await koios.submitTx(tx.to_cbor_hex());
    }
    console.log(`\t ✅ Submitted ${explorerUrl}`);
    console.log(`\t ⏳ Waiting for ≥${minConfirmations} confirmations...`);
    // CAREFUL: it's possible that a transaction gets rolled back and never accepted by any node ever
    //          in this case, you have no option but to just resubmit the transaction
    //          but this is very rare, so we ignore this case
    const confirmations = isDry ? minConfirmations : await awaitTx(txHashString, minConfirmations);
    console.log(`\t ✅ Got ${confirmations} confirmations`);
    // append to a file to track what we've already sent
    const newlyAdded = chunk.map(target => `${target.address},${explorerUrl}`).join("\n");
    if (isDry) {
        console.log(newlyAdded);
    } else {
        writeFileSync("result.csv", newlyAdded + "\n", { flag: "a" });
    }
}

function awaitTx(txHash: string, targetConfirmations: number): Promise<number> {
    return new Promise((res) => {
        const confirmation = setInterval(
            async () => {
                // https://api.koios.rest/#post-/tx_status
                const isConfirmedResponse = await fetch(
                    `${KOIOS_URL}/tx_status`,
                    {
                        method: "POST",
                        headers: {
                            "accept": "application/json",
                            "content-type": "application/json",
                        },
                        body: JSON.stringify({
                            _tx_hashes: [txHash]
                        }),
                    }
                );
                if (isConfirmedResponse.ok) {
                    const response = await isConfirmedResponse.json();
                    const foundConfirmations = response[0].num_confirmations;
                    if (foundConfirmations >= targetConfirmations) {
                        clearInterval(confirmation);
                        return res(foundConfirmations);
                    }
                } else {
                    console.error(isConfirmedResponse);
                }
            },
            10 * 1000 // 10 seconds
        );
    });
}
