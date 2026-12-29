import { BaseDirectory, readFile, readDir, writeFile } from "@tauri-apps/plugin-fs";
import localforage from "localforage";
import { alertError, alertNormal, alertStore, alertWait, alertMd, alertConfirm } from "../alert";
import { LocalWriter, forageStorage, requiresFullEncoderReload, setSaveDbPaused } from "../globalApi.svelte";
import { isTauri } from "src/ts/platform"
import { decodeRisuSave, encodeRisuSave } from "../storage/risuSave";
import { saveKV } from "../storage/saveKV";
import { getDatabase, setDatabaseLite } from "../storage/database.svelte";
import { relaunch } from "@tauri-apps/plugin-process";
import { decryptBuffer, encryptBuffer, sleep } from "../util";
import { hubURL } from "../characterCards";
import { language } from "src/lang";
import { collectColdStorageBackupPayloads, confirmIncompleteColdStorageOperation, getColdStorageBackupKey, getColdStorageItem, isColdStorageBackupData, isValidColdStorageItem, listColdDataKeys, listPluginStorageColdKeys, pluginStorage, setColdStorageItem } from "../process/coldstorage.svelte";
import { getPluginStorageIndexPointer } from "../process/coldstorageData";
import { DBState } from "../stores.svelte";

function getBasename(data:string){
    const baseNameRegex = /\\/g
    const splited = data.replace(baseNameRegex, '/').split('/')
    const lasts = splited[splited.length-1]
    return lasts
}

function formatSkippedAssetsSuffix(
    missingAssets: string[],
    assetMap: Map<string, { charName: string; assetName: string }>
): string {
    if (missingAssets.length === 0) return ''
    const skippedItems = missingAssets.map((key) => {
        const assetInfo = assetMap.get(key)
        return assetInfo ? `'${assetInfo.assetName}' from ${assetInfo.charName}` : `'${key}'`
    }).join(', ')
    return `\n(Skipping... ${skippedItems})`
}

async function writeCapacitorBackupAssetBatches(
    writer: LocalWriter,
    assetKeys: string[],
    assetMap: Map<string, { charName: string; assetName: string }>,
    missingAssets: string[],
    label: string
) {
    const BATCH_SIZE = 40
    const total = assetKeys.length
    for (let i = 0; i < total; i += BATCH_SIZE) {
        const batch = assetKeys.slice(i, i + BATCH_SIZE)
        const doneCount = Math.min(i + batch.length, total)
        alertWait(`${label} (${doneCount} / ${total})${formatSkippedAssetsSuffix(missingAssets, assetMap)}`)
        const res = await writer.writeBackupKeysBatch(batch)
        if (res.missingKeys.length > 0) {
            missingAssets.push(...res.missingKeys)
        }
    }
}

export async function SaveLocalBackup(){
    alertWait("Saving local backup...")
    const db = getDatabase()
    const coldStoragePayloads = await collectColdStorageBackupPayloads(db)
    const unavailableColdStorageKeys = [...coldStoragePayloads.missingKeys, ...coldStoragePayloads.invalidKeys]
    if(!await confirmIncompleteColdStorageOperation(db, unavailableColdStorageKeys, 'backup')){
        return
    }

    const writer = new LocalWriter()
    const r = await writer.init()
    if(!r){
        alertError('Failed')
        return
    }

    const assetMap = new Map<string, { charName: string, assetName: string }>()
    if (db.characters) {
        for (const char of db.characters) {
            if (!char) continue
            const charName = char.name ?? 'Unknown Character'

            if (char.image) assetMap.set(char.image, { charName: charName, assetName: 'Main Image' })

            if (char.emotionImages) {
                for (const em of char.emotionImages) {
                    if (em && em[1]) assetMap.set(em[1], { charName: charName, assetName: em[0] })
                }
            }
            if (char.type !== 'group') {
                if (char.additionalAssets) {
                    for (const em of char.additionalAssets) {
                        if (em && em[1]) assetMap.set(em[1], { charName: charName, assetName: em[0] })
                    }
                }
                if (char.vits) {
                    const keys = Object.keys(char.vits.files)
                    for (const key of keys) {
                        const vit = char.vits.files[key]
                        if (vit) assetMap.set(vit, { charName: charName, assetName: key })
                    }
                }
                if (char.ccAssets) {
                    for (const asset of char.ccAssets) {
                        if (asset && asset.uri) assetMap.set(asset.uri, { charName: charName, assetName: asset.name })
                    }
                }
            }
        }
    }
    if (db.userIcon) {
        assetMap.set(db.userIcon, { charName: 'User Settings', assetName: 'User Icon' })
    }
    if (db.customBackground) {
        assetMap.set(db.customBackground, { charName: 'User Settings', assetName: 'Custom Background' })
    }
    const missingAssets: string[] = []

    try {
        if(isTauri){
            const assets = await readDir('assets', {baseDir: BaseDirectory.AppData})
            let i = 0;
            for(let asset of assets){
                i += 1;
                alertWait(`Saving local Backup... (${i} / ${assets.length})${formatSkippedAssetsSuffix(missingAssets, assetMap)}`)

                const key = asset.name
                if(!key || asset.isDirectory){
                    continue
                }
                const data = await readFile('assets/' + asset.name, {baseDir: BaseDirectory.AppData})
                if (data) {
                    await writer.writeBackup(key, data)
                } else {
                    missingAssets.push(key)
                }
            }
        }
        else if (!forageStorage.isAccount && forageStorage.isCapacitorSqlite && writer.canUseNativeBackupBatch()) {
            // Ultra-fast zero-copy native Android backup export: streams all assets straight from native disk to MediaStore
            const assetKeys = (await forageStorage.keysWithPrefix('assets/'))
                .filter((k) => !!k && k.startsWith('assets/'))
            await writeCapacitorBackupAssetBatches(writer, assetKeys, assetMap, missingAssets, 'Saving local Backup...')
        }
        else{
            const keys = await forageStorage.keys()

            for(let i=0;i<keys.length;i++){
                const key = keys[i]
                alertWait(`Saving local Backup... (${i + 1} / ${keys.length})${formatSkippedAssetsSuffix(missingAssets, assetMap)}`)

                if(!key || !key.startsWith('assets/')){
                    continue
                }
                let data: Uint8Array | undefined;
                let isCached = false;
                if(forageStorage.isAccount && key.startsWith('assets/')){
                    if(DBState.db.skipSavingAssetsOnWebSync){
                        continue
                    }

                    const cached = await localforage.getItem(key) as ArrayBuffer;
                    if(cached) {
                        isCached = true;
                        data = new Uint8Array(cached);
                    }
                }
                
                if (!data) {
                    data = await forageStorage.getItem(key) as unknown as Uint8Array
                }

                if (data) {
                    await writer.writeBackup(key, data)
                } else {
                    missingAssets.push(key)
                }
                if(forageStorage.isAccount && !isCached){
                    await sleep(1000)
                }
            }
        }

        for(let i=0;i<coldStoragePayloads.payloads.length;i++){
            const payload = coldStoragePayloads.payloads[i]
            let message = `Saving local Backup Cold data... (${i + 1} / ${coldStoragePayloads.payloads.length})`
            alertWait(message)
            await writer.writeBackup(payload.backupName, payload.encoded)
        }

        const dbWithoutAccount = { ...db, account: undefined }
        let dbData = await encodeRisuSave(dbWithoutAccount, { compression: true, kv: saveKV })

        const shouldEncryptBackup = location.origin.endsWith('risuai.xyz') && (forageStorage.isAccount || (db.encryptLocalBackup ?? true))
        if(shouldEncryptBackup){
            const time = Date.now()
            const key = (await (await fetch(`https://sv.risuai.xyz/cryptokey?key=${time}`)).json()).key
            const encrypted = await encryptBuffer(dbData, key)
            await writer.writeBackup('encryption.risudat', new TextEncoder().encode(JSON.stringify({ time, type: 'account' })))
            dbData = new Uint8Array(encrypted)
        }

        alertWait(`Saving local Backup... (Saving database)`) 

        await writer.writeBackup('database.risudat', dbData)
        await writer.close()
    } catch (err) {
        await writer.abort(err instanceof Error ? err.message : String(err))
        throw err
    }

    if (missingAssets.length > 0) {
        let message = 'Backup Successful, but the following assets were missing and skipped:\n\n'
        for (const key of missingAssets) {
            const assetInfo = assetMap.get(key)
            if (assetInfo) {
                message += `* **${assetInfo.assetName}** (from *${assetInfo.charName}*)  \n  *File: ${key}*\n`
            } else {
                message += `* **Unknown Asset**  \n  *File: ${key}*\n`
            }
        }
        alertMd(message)
    } else {
        alertNormal('Success')
    }
}

/**
 * Saves a partial local backup with only critical assets.
 * 
 * Differences from SaveLocalBackup:
 * - Only includes profile images for characters/groups (excludes emotion images, additional assets, VITS files, CC assets)
 * - Additionally includes: persona icons, folder images, bot preset images
 * - Processes only assets in assetMap (selective) instead of all .png files in assets folder
 * - Faster and more efficient for quick backups
 * - Ideal for backing up core visual identity without bulk data
 */
export async function SavePartialLocalBackup(){
    // First confirmation: Explain the difference from regular backup
    const firstConfirm = await alertConfirm(language.partialBackupFirstConfirm)
    
    if (!firstConfirm) {
        return
    }
    
    // Second confirmation: Final warning about not saving assets
    const secondConfirm = await alertConfirm(language.partialBackupSecondConfirm)
    
    if (!secondConfirm) {
        return
    }
    
    alertWait("Saving partial local backup...")
    const db = getDatabase()
    const coldStoragePayloads = await collectColdStorageBackupPayloads(db)
    const unavailableColdStorageKeys = [...coldStoragePayloads.missingKeys, ...coldStoragePayloads.invalidKeys]
    if(!await confirmIncompleteColdStorageOperation(db, unavailableColdStorageKeys, 'backup')){
        return
    }

    const writer = new LocalWriter()
    const r = await writer.init()
    if(!r){
        alertError('Failed')
        return
    }

    const assetMap = new Map<string, { charName: string, assetName: string }>()
    
    // Only collect main profile images for both characters and groups
    if (db.characters) {
        for (const char of db.characters) {
            if (!char) continue
            const charName = char.name ?? 'Unknown Character'
            
            // Save the main profile image (supports both character and group types)
            // Note: emotionImages are intentionally excluded from partial backup
            if (char.image) {
                assetMap.set(char.image, { charName: charName, assetName: 'Profile Image' })
            }
        }
    }
    
    // User icon
    if (db.userIcon) {
        assetMap.set(db.userIcon, { charName: 'User Settings', assetName: 'User Icon' })
    }
    
    // Persona icons
    if (db.personas) {
        for (const persona of db.personas) {
            if (persona && persona.icon) {
                assetMap.set(persona.icon, { charName: 'Persona', assetName: `${persona.name} Icon` })
            }
        }
    }
    
    // Custom background
    if (db.customBackground) {
        assetMap.set(db.customBackground, { charName: 'User Settings', assetName: 'Custom Background' })
    }
    
    // Folder images in characterOrder
    if (db.characterOrder) {
        for (const item of db.characterOrder) {
            if (typeof item !== 'string' && item.img) {
                assetMap.set(item.img, { charName: 'Folder', assetName: `${item.name} Folder Image` })
            }
            if (typeof item !== 'string' && item.imgFile) {
                assetMap.set(item.imgFile, { charName: 'Folder', assetName: `${item.name} Folder Image File` })
            }
        }
    }
    
    // Bot preset images
    if (db.botPresets) {
        for (const preset of db.botPresets) {
            if (preset && preset.image) {
                assetMap.set(preset.image, { charName: 'Preset', assetName: `${preset.name} Preset Image` })
            }
        }
    }
    
    const missingAssets: string[] = []

    if(isTauri){
        // readDir returns entries without 'assets/' prefix, unlike forageStorage.keys()
        const assets = await readDir('assets', {baseDir: BaseDirectory.AppData})
        let i = 0;
        for(let asset of assets){
            if(!asset.name || asset.isDirectory){
                continue
            }

            const keyWithPrefix = asset.name.startsWith('assets/') ? asset.name : `assets/${asset.name}`
            
            // Only process if this asset is in our map (profile images only)
            if(!assetMap.has(keyWithPrefix)){
                continue
            }
            
            i += 1;
            let message = `Saving partial local backup... (${i} / ${assetMap.size})`
            if (missingAssets.length > 0) {
                const skippedItems = missingAssets.map(key => {
                    const assetInfo = assetMap.get(key);
                    return assetInfo ? `'${assetInfo.assetName}' from ${assetInfo.charName}` : `'${key}'`;
                }).join(', ');
                message += `\n(Skipping... ${skippedItems})`;
            }
            alertWait(message)

            const data = await readFile(keyWithPrefix, {baseDir: BaseDirectory.AppData})
            if (data) {
                await writer.writeBackup(keyWithPrefix, data)
            } else {
                missingAssets.push(keyWithPrefix)
            }
        }
    }
    else if (!forageStorage.isAccount && forageStorage.isCapacitorSqlite && writer.canUseNativeBackupBatch()) {
        const assetKeys = Array.from(assetMap.keys()).filter((k) => !!k && k.startsWith('assets/'))
        await writeCapacitorBackupAssetBatches(writer, assetKeys, assetMap, missingAssets, 'Saving partial local backup...')
    }
    else{
        const assetKeys = Array.from(assetMap.keys())

        for(let i=0;i<assetKeys.length;i++){
            const key = assetKeys[i]
            let message = `Saving partial local backup... (${i + 1} / ${assetKeys.length})`
            if (missingAssets.length > 0) {
                const skippedItems = missingAssets.map(key => {
                    const assetInfo = assetMap.get(key);
                    return assetInfo ? `'${assetInfo.assetName}' from ${assetInfo.charName}` : `'${key}'`;
                }).join(', ');
                message += `\n(Skipping... ${skippedItems})`;
            }
            alertWait(message)

            if(!key || !key.startsWith('assets/')){
                continue
            }
            
            let data: Uint8Array | undefined;
            let isCached = false;
            if(forageStorage.isAccount && key.startsWith('assets/')){
                const cached = await localforage.getItem(key) as ArrayBuffer;
                if(cached) {
                    isCached = true;
                    data = new Uint8Array(cached);
                }
            }
            
            if (!data) {
                data = await forageStorage.getItem(key) as unknown as Uint8Array
            }

            if (data) {
                await writer.writeBackup(key, data)
            } else {
                missingAssets.push(key)
            }
            if(forageStorage.isAccount && !isCached){
                await sleep(100)
            }
        }
    }

    try {
        for(let i=0;i<coldStoragePayloads.payloads.length;i++){
            const payload = coldStoragePayloads.payloads[i]
            let message = `Saving partial local Backup Cold data... (${i + 1} / ${coldStoragePayloads.payloads.length})`
            alertWait(message)
            await writer.writeBackup(payload.backupName, payload.encoded)
        }

        const dbWithoutAccount = { ...db, account: undefined }
        const dbData = await encodeRisuSave(dbWithoutAccount, { compression: true, kv: saveKV })

        alertWait(`Saving partial local backup... (Saving database)`) 

        await writer.writeBackup('database.risudat', dbData)
        await writer.close()
    } catch (err) {
        await writer.abort(err instanceof Error ? err.message : String(err))
        throw err
    }

    if (missingAssets.length > 0) {
        let message = 'Partial backup successful, but the following profile images were missing and skipped:\n\n'
        for (const key of missingAssets) {
            const assetInfo = assetMap.get(key)
            if (assetInfo) {
                message += `* **${assetInfo.assetName}** (from *${assetInfo.charName}*)  \n  *File: ${key}*\n`
            } else {
                message += `* **Unknown Asset**  \n  *File: ${key}*\n`
            }
        }
        alertMd(message)
    } else {
        alertNormal('Success')
    }
}

export async function LoadLocalBackup(file: File){
    try {
        const encryptionMeta:{
            type: 'none' | 'account';
            time?: number;
        } = {
            type: 'none'
        }

        const reader = file.stream().getReader();
        const textDecoder = new TextDecoder();
        let bytesRead = 0;
        // O(N) amortized growable ring-style buffer (eliminates O(N^2) gigabyte reallocation churn on 60+ MB backup assets)
        const COMPACT_SHRINK_THRESHOLD = 4 * 1024 * 1024;
        let buf = new Uint8Array(256 * 1024);
        let bufStart = 0;
        let bufEnd = 0;
        const appendChunk = (chunk: Uint8Array) => {
            const avail = bufEnd - bufStart;
            const needed = avail + chunk.length;
            if (bufEnd + chunk.length <= buf.length) {
                buf.set(chunk, bufEnd);
                bufEnd += chunk.length;
                return;
            }
            if (needed <= buf.length) {
                if (avail > 0) {
                    buf.copyWithin(0, bufStart, bufEnd);
                }
                buf.set(chunk, avail);
                bufStart = 0;
                bufEnd = needed;
                return;
            }
            let nextCap = Math.max(buf.length, 256 * 1024);
            while (nextCap < needed) {
                // True amortized O(N) doubling (capped at +16 MB per step for huge media assets)
                const stepCap = nextCap < 16 * 1024 * 1024 ? nextCap * 2 : nextCap + 16 * 1024 * 1024;
                nextCap = Math.max(needed, stepCap);
            }
            const next = new Uint8Array(nextCap);
            if (avail > 0) {
                next.set(buf.subarray(bufStart, bufEnd), 0);
            }
            next.set(chunk, avail);
            buf = next;
            bufStart = 0;
            bufEnd = needed;
        };
        const compactIfLarge = () => {
            const avail = bufEnd - bufStart;
            if (avail === 0) {
                bufStart = 0;
                bufEnd = 0;
                if (buf.length > COMPACT_SHRINK_THRESHOLD) {
                    buf = new Uint8Array(256 * 1024);
                }
            } else if (buf.length > COMPACT_SHRINK_THRESHOLD && avail <= 256 * 1024) {
                const shrunk = new Uint8Array(256 * 1024);
                shrunk.set(buf.subarray(bufStart, bufEnd), 0);
                buf = shrunk;
                bufStart = 0;
                bufEnd = avail;
            }
        };

        let pendingDatabase: Uint8Array | null = null;
        const restoredColdStorageKeys = new Set<string>();
        //items that don't look like character/chat data may be pluginStorage values,
        //which can only be identified once the database (written last) is decoded
        const pendingPluginColdStorage = new Map<string, unknown>();

        const useBatchRestore = !isTauri && !forageStorage.isAccount && forageStorage.isCapacitorSqlite;
        let pendingAssetBatch: { key: string; value: Uint8Array }[] = [];
        let pendingAssetBatchBytes = 0;
        const BATCH_MAX_ITEMS = 32;
        const BATCH_MAX_BYTES = 3 * 1024 * 1024;
        let lastUiUpdateAt = 0;
        let restoredAssetsCount = 0;

        const flushAssetBatch = async () => {
            if (pendingAssetBatch.length === 0) return;
            const toWrite = pendingAssetBatch;
            pendingAssetBatch = [];
            pendingAssetBatchBytes = 0;
            await forageStorage.setItemsBatch(toWrite);
        };

        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }

            bytesRead += value.length;
            const now = performance.now();
            if (now - lastUiUpdateAt >= 100 || bytesRead >= file.size) {
                lastUiUpdateAt = now;
                const progress = file.size > 0 ? ((bytesRead / file.size) * 100).toFixed(1) : '0.0';
                alertWait(`Loading local Backup... (${progress}% · 에셋 ${restoredAssetsCount}개)`);
            }

            appendChunk(value);

            const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
            while (bufStart + 4 <= bufEnd) {
                const nameLength = view.getUint32(bufStart, true);
                if (nameLength === 0 || nameLength > 4096) {
                    throw new Error(`Invalid backup entry name length: ${nameLength}`);
                }

                if (bufStart + 4 + nameLength > bufEnd) {
                    break;
                }
                const name = textDecoder.decode(buf.subarray(bufStart + 4, bufStart + 4 + nameLength));

                if (bufStart + 4 + nameLength + 4 > bufEnd) {
                    break;
                }
                const dataLength = view.getUint32(bufStart + 4 + nameLength, true);
                const dataStart = bufStart + 4 + nameLength + 4;

                if (dataStart + dataLength > bufEnd) {
                    break;
                }
                const dataView = buf.subarray(dataStart, dataStart + dataLength);

                if (name === 'encryption.risudat') {
                    try {
                        const meta = JSON.parse(textDecoder.decode(dataView)) as typeof encryptionMeta
                        if (meta.type === 'account' && meta.time) {
                            encryptionMeta.type = 'account'
                            encryptionMeta.time = meta.time
                        } else {
                            alertError('Invalid encryption metadata, will attempt to load database backup without decryption.')
                        }
                    } catch (e) {
                        console.error('Failed to parse encryption metadata:', e)
                        alertError('Failed to parse encryption metadata, will attempt to load database backup without decryption.')
                    }
                }

                else if (name === 'database.risudat') {
                    pendingDatabase = buf.slice(dataStart, dataStart + dataLength);
                }

                else {
                    const coldStorageKey = getColdStorageBackupKey(name)
                    let handledAsColdStorage = false

                    if (coldStorageKey) {
                        handledAsColdStorage = true
                        try {
                            const text = textDecoder.decode(dataView)
                            const jsonData = JSON.parse(text)

                            if (isColdStorageBackupData(jsonData)) {
                                if(await setColdStorageItem(coldStorageKey, jsonData)){
                                    restoredColdStorageKeys.add(coldStorageKey)
                                } else {
                                    console.error(`Failed to restore cold storage item ${coldStorageKey}`)
                                }
                            } else {
                                pendingPluginColdStorage.set(coldStorageKey, jsonData)
                            }
                        } catch (e) {
                            console.error(`Failed to parse cold storage item ${coldStorageKey}:`, e)
                        }
                    }

                    if (!handledAsColdStorage) {
                        restoredAssetsCount += 1;
                        if (isTauri) {
                            await writeFile(`assets/` + name, dataView, { baseDir: BaseDirectory.AppData });
                        } else if (useBatchRestore) {
                            if (dataLength > 512 * 1024) {
                                // Stream large assets directly from subarray view (zero extra 60+ MB copy!)
                                await flushAssetBatch();
                                await forageStorage.setItem('assets/' + name, dataView);
                            } else {
                                const dataCopy = buf.slice(dataStart, dataStart + dataLength);
                                pendingAssetBatch.push({ key: 'assets/' + name, value: dataCopy });
                                pendingAssetBatchBytes += dataCopy.byteLength;
                                if (
                                    pendingAssetBatch.length >= BATCH_MAX_ITEMS ||
                                    pendingAssetBatchBytes >= BATCH_MAX_BYTES
                                ) {
                                    await flushAssetBatch();
                                }
                            }
                        } else {
                            const dataCopy = buf.slice(dataStart, dataStart + dataLength);
                            await forageStorage.setItem('assets/' + name, dataCopy);
                        }
                    }
                }
                if (forageStorage.isAccount) {
                    await sleep(1000);
                } else if (!useBatchRestore) {
                    const loopNow = performance.now();
                    if (loopNow - lastUiUpdateAt >= 60) {
                        await sleep(0);
                    }
                }

                bufStart = dataStart + dataLength;
            }
            compactIfLarge();
        }
        buf = new Uint8Array(0);

        await flushAssetBatch();
        alertWait('Loading local Backup... (데이터베이스 복원 중...)');

        if(!pendingDatabase){
            alertError('Failed, Is file corrupted?')
            return
        }

        let db = pendingDatabase;
        if(encryptionMeta.type === 'account' && encryptionMeta.time){
            try {
                const response = await fetch(`https://sv.risuai.xyz/cryptokey?key=${encryptionMeta.time}`)
                if(!response.ok){
                    throw new Error(`Encryption key request failed (HTTP ${response.status})`)
                }
                const key = (await response.json())?.key
                if(typeof key !== 'string' || key.trim().length === 0){
                    throw new Error('Invalid encryption key response')
                }
                const decrypted = await decryptBuffer(db, key)
                db = new Uint8Array(decrypted)
            }
            catch (e) {
                console.error('Failed to decrypt database backup:', e)
                alertError(`Failed to restore encrypted database backup: ${e instanceof Error ? e.message : String(e)}`)
                return
            }
        }
        const { database: dbData, kv: kvData } = await decodeRisuSave(db);
        const restorePendingPluginItem = async (key: string) => {
            if(!pendingPluginColdStorage.has(key)){
                return
            }
            const value = pendingPluginColdStorage.get(key)
            pendingPluginColdStorage.delete(key)
            if(await setColdStorageItem(key, value)){
                restoredColdStorageKeys.add(key)
            } else {
                console.error(`Failed to restore cold storage item ${key}`)
            }
        }
        //the plugin storage index has to be restored first: it lists the large plugin storage items
        const pluginStorageIndex = getPluginStorageIndexPointer(dbData)
        if(pluginStorageIndex){
            await restorePendingPluginItem(pluginStorageIndex)
        }
        const legacyPluginStorageKeys = new Set(listPluginStorageColdKeys(dbData))
        const pluginStorageColdKeys = new Set([
            ...legacyPluginStorageKeys,
            ...await pluginStorage.referencedIds(dbData.pluginCustomStorage)
        ])
        for(const key of Array.from(pendingPluginColdStorage.keys())){
            if(!pluginStorageColdKeys.has(key)){
                console.warn(`Skipping invalid cold storage backup item ${key}`)
                continue
            }
            await restorePendingPluginItem(key)
        }
        const missingColdStorageKeys:string[] = []
        for(const key of await listColdDataKeys(dbData)){
            if(restoredColdStorageKeys.has(key)){
                continue
            }
            const isPluginStorage = pluginStorageColdKeys.has(key)
            let existingColdStorage = await getColdStorageItem(key)
            if(legacyPluginStorageKeys.has(key)){
                //legacy per-key items may hold null
                existingColdStorage ??= null
            } else {
                existingColdStorage ??= undefined
            }
            if(!isValidColdStorageItem(existingColdStorage, isPluginStorage)){
                missingColdStorageKeys.push(key)
            }
        }
        if(!await confirmIncompleteColdStorageOperation(dbData, missingColdStorageKeys, 'restore')){
            return
        }

        // Pause background saveDb() and pagehide flush while atomically committing the restored database
        // so saveKV.load()/setDatabaseLite() cannot trigger a competing write over database/database.bin.
        setSaveDbPaused(true);
        try {
            requiresFullEncoderReload.state = true;
            if (isTauri) {
                await writeFile('database/database.bin', db, { baseDir: BaseDirectory.AppData });
                setDatabaseLite(dbData);
                saveKV.load(kvData);
                await relaunch();
                alertStore.set({
                    type: "wait",
                    msg: "Success, Refreshing your app."
                });
            } else {
                await forageStorage.setItem('database/database.bin', db);
                setDatabaseLite(dbData);
                saveKV.load(kvData);
                location.search = '';
                alertStore.set({
                    type: "wait",
                    msg: "Success, Refreshing your app."
                });
            }
        } catch (commitErr) {
            setSaveDbPaused(false);
            throw commitErr;
        }

        alertNormal('Success');
    } catch (error) {
        setSaveDbPaused(false);
        console.error(error);
        alertError('Failed, Is file corrupted?')
    }
}
