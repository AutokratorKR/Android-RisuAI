package org.androidrisuai.app;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.util.Log;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * High-performance Android native SQLite (WAL mode) + persistent file-backed BLOB store.
 *
 * Storage tiers (transparent to RisuAI; 100% compatible with original RisuAI save formats):
 *  - TYPE_INLINE (0): Non-asset values <= 256 KB stored directly inside SQLite WAL BLOB rows.
 *  - TYPE_FILE   (1): Large non-asset values > 256 KB (e.g. database.bin, backups) stored atomically
 *                     in getFilesDir()/risu_blobs/ and indexed in SQLite. Avoids Android's 2 MB
 *                     CursorWindow SQLiteBlobTooBigException and enables zero-copy FileInputStream reads.
 *  - TYPE_ASSET  (2): assets/<filename> entries stored directly in getFilesDir()/risu_assets/<filename>
 *                     and indexed in SQLite. Eliminates double storage and lets MainActivity stream
 *                     /api/asset/<hex> directly from disk with zero Base64 overhead.
 */
public class RisuSqliteStore extends SQLiteOpenHelper implements RisuLocalStorageServer.StorageSink {

    private static final String TAG = "RisuSqliteStore";
    private static final String DB_NAME = "risuai_store.db";
    private static final int DB_VERSION = 1;

    public static final int TYPE_INLINE = 0;
    public static final int TYPE_FILE = 1;
    public static final int TYPE_ASSET = 2;

    // Keep inline BLOBs well below Android's 2 MB CursorWindow limit.
    public static final int INLINE_THRESHOLD = 256 * 1024;

    private static volatile RisuSqliteStore instance;

    private final Object writeLock = new Object();
    private final File assetsDir;
    private final File blobsDir;
    private final File stagingDir;
    private final ConcurrentHashMap<String, StagingHandle> activeWrites = new ConcurrentHashMap<>();

    public static class ReadResult {
        public final InputStream stream;
        public final long size;

        public ReadResult(InputStream stream, long size) {
            this.stream = stream;
            this.size = size;
        }
    }

    public static class KeySize {
        public final String key;
        public final long size;

        public KeySize(String key, long size) {
            this.key = key;
            this.size = size;
        }
    }

    public static class BatchItem {
        public final String key;
        public final byte[] data;

        public BatchItem(String key, byte[] data) {
            this.key = key;
            this.data = data != null ? data : new byte[0];
        }
    }

    public interface BatchSource {
        int size();
        String getKey(int index);
        byte[] decodeData(int index);
    }

    private static class StagingHandle {
        final String key;
        final File tempFile;
        final FileOutputStream out;
        long totalBytes = 0L;

        StagingHandle(String key, File tempFile, FileOutputStream out) {
            this.key = key;
            this.tempFile = tempFile;
            this.out = out;
        }
    }

    private RisuSqliteStore(Context context) {
        super(context.getApplicationContext(), DB_NAME, null, DB_VERSION);
        Context appCtx = context.getApplicationContext();
        this.assetsDir = new File(appCtx.getFilesDir(), "risu_assets");
        this.blobsDir = new File(appCtx.getFilesDir(), "risu_blobs");
        this.stagingDir = new File(appCtx.getFilesDir(), "risu_staging");
        ensureDir(assetsDir);
        ensureDir(blobsDir);
        ensureDir(stagingDir);
        cleanupStaleStagingFiles();
        setWriteAheadLoggingEnabled(true);
    }

    public static RisuSqliteStore getInstance(Context context) {
        if (instance == null) {
            synchronized (RisuSqliteStore.class) {
                if (instance == null) {
                    instance = new RisuSqliteStore(context);
                }
            }
        }
        return instance;
    }

    private static void ensureDir(File dir) {
        if (!dir.exists()) {
            dir.mkdirs();
        }
    }

    private void cleanupStaleStagingFiles() {
        cleanupTempFilesInDir(stagingDir, null);
        cleanupTempFilesInDir(blobsDir, ".tmp_");
        cleanupTempFilesInDir(assetsDir, ".tmp_");
    }

    private static void cleanupTempFilesInDir(File dir, String requiredPrefix) {
        try {
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.isFile() && (requiredPrefix == null || f.getName().startsWith(requiredPrefix))) {
                        f.delete();
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    /**
     * Non-blocking WAL checkpoint for Android lifecycle hooks (onStop).
     * Flushes WAL frames into the main database file without blocking active readers.
     */
    public void checkpointPassive() {
        try {
            SQLiteDatabase db = getWritableDatabase();
            execPragma(db, "PRAGMA wal_checkpoint(PASSIVE);");
        } catch (Exception e) {
            Log.w(TAG, "checkpointPassive warning", e);
        }
    }

    /**
     * Releases SQLite page cache memory under Android memory pressure (onTrimMemory).
     */
    public void releaseMemory() {
        try {
            SQLiteDatabase db = getReadableDatabase();
            execPragma(db, "PRAGMA shrink_memory;");
            SQLiteDatabase.releaseMemory();
        } catch (Exception e) {
            Log.w(TAG, "releaseMemory warning", e);
        }
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        try {
            db.enableWriteAheadLogging();
        } catch (Exception e) {
            Log.w(TAG, "enableWriteAheadLogging failed", e);
        }
    }

    @Override
    public void onOpen(SQLiteDatabase db) {
        super.onOpen(db);
        if (!db.isReadOnly()) {
            execPragma(db, "PRAGMA synchronous=NORMAL;");
            execPragma(db, "PRAGMA temp_store=DEFAULT;");
            execPragma(db, "PRAGMA cache_size=-4000;");
            execPragma(db, "PRAGMA busy_timeout=5000;");
        }
    }

    private static void execPragma(SQLiteDatabase db, String sql) {
        Cursor c = null;
        try {
            c = db.rawQuery(sql, null);
            if (c != null) {
                c.moveToFirst();
            }
        } catch (Exception e) {
            Log.w(TAG, "Pragma failed: " + sql, e);
        } finally {
            if (c != null) {
                try { c.close(); } catch (Exception ignored) {}
            }
        }
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS kv_store (" +
            "k TEXT PRIMARY KEY NOT NULL, " +
            "storage_type INTEGER NOT NULL, " +
            "v BLOB, " +
            "file_name TEXT, " +
            "size INTEGER NOT NULL DEFAULT 0, " +
            "updated_at INTEGER NOT NULL DEFAULT 0" +
            ");"
        );
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        // Schema v1
    }

    /**
     * Returns safe basename if key is a direct "assets/<filename>" entry (no subdirectories).
     */
    public static String extractDirectAssetBasename(String key) {
        if (key == null || !key.startsWith("assets/")) return null;
        String base = key.substring("assets/".length());
        if (base.isEmpty()
            || base.equals(".")
            || base.equals("..")
            || base.contains("/")
            || base.contains("\\")) {
            return null;
        }
        return base;
    }

    private static String blobFileNameForKey(String key) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(key.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2 + 4);
            for (byte b : digest) {
                sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
                sb.append(Character.forDigit(b & 0xF, 16));
            }
            sb.append(".bin");
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(key.hashCode()) + "_" + Math.abs(key.length()) + ".bin";
        }
    }

    private static boolean isCriticalDatabaseKey(String key) {
        return key != null && key.startsWith("database/");
    }

    private static void syncOutputStream(FileOutputStream fos, boolean durableSync) {
        try {
            fos.flush();
            if (durableSync) {
                fos.getFD().sync();
            }
        } catch (Exception e) {
            Log.w(TAG, "fsync warning", e);
        }
    }

    private static void atomicMoveFile(File source, File target, boolean durableSync) throws IOException {
        File parent = target.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        if (source.renameTo(target)) {
            return;
        }
        // Fallback: copy into a sibling temp file in the SAME directory, fsync if critical, then atomic rename.
        // Never truncate `target` in place so an interrupted write can never corrupt an existing save.
        File siblingTmp = new File(parent, ".tmp_" + UUID.randomUUID().toString() + "_" + target.getName());
        try (FileInputStream fis = new FileInputStream(source);
             FileOutputStream fos = new FileOutputStream(siblingTmp)) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = fis.read(buf)) != -1) {
                fos.write(buf, 0, n);
            }
            syncOutputStream(fos, durableSync);
        } catch (IOException e) {
            siblingTmp.delete();
            throw e;
        }
        if (!siblingTmp.renameTo(target)) {
            siblingTmp.delete();
            throw new IOException("Atomic rename failed for " + target.getName());
        }
        source.delete();
    }

    private static void writeBytesAtomically(File target, byte[] data, boolean durableSync) throws IOException {
        File parent = target.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        // Create temp file directly in target's parent directory so POSIX rename() is always atomic
        File tmp = new File(parent, ".tmp_" + UUID.randomUUID().toString() + "_" + target.getName());
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            if (data != null && data.length > 0) {
                fos.write(data);
            }
            syncOutputStream(fos, durableSync);
        } catch (IOException e) {
            tmp.delete();
            throw e;
        }
        if (!tmp.renameTo(target)) {
            tmp.delete();
            throw new IOException("Atomic rename failed for " + target.getName());
        }
    }

    private static class OldEntry {
        final int type;
        final String fileName;

        OldEntry(int type, String fileName) {
            this.type = type;
            this.fileName = fileName;
        }
    }

    private OldEntry queryOldEntryLocked(SQLiteDatabase db, String key) {
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT storage_type, file_name FROM kv_store WHERE k = ?", new String[]{key});
            if (c.moveToFirst()) {
                return new OldEntry(c.getInt(0), c.isNull(1) ? null : c.getString(1));
            }
        } finally {
            if (c != null) c.close();
        }
        return null;
    }

    private void cleanupObsoleteFile(OldEntry oldEntry, int newType, String newFileName) {
        if (oldEntry == null || oldEntry.fileName == null || oldEntry.fileName.isEmpty()) {
            return;
        }
        if (oldEntry.type == newType && oldEntry.fileName.equals(newFileName)) {
            return;
        }
        try {
            if (oldEntry.type == TYPE_FILE) {
                File oldFile = new File(blobsDir, oldEntry.fileName);
                if (oldFile.exists()) oldFile.delete();
            } else if (oldEntry.type == TYPE_ASSET) {
                File oldFile = new File(assetsDir, oldEntry.fileName);
                if (oldFile.exists()) oldFile.delete();
            }
        } catch (Exception ignored) {
        }
    }

    public void putBytes(String key, byte[] data) throws IOException {
        if (key == null || key.isEmpty()) {
            throw new IllegalArgumentException("Key is empty");
        }
        byte[] safeData = data != null ? data : new byte[0];
        String assetBase = extractDirectAssetBasename(key);

        synchronized (writeLock) {
            SQLiteDatabase db = getWritableDatabase();
            OldEntry oldEntry = queryOldEntryLocked(db, key);
            ContentValues cv = new ContentValues();
            cv.put("k", key);
            cv.put("size", safeData.length);
            cv.put("updated_at", System.currentTimeMillis());

            int newType;
            String newFileName = null;

            if (assetBase != null) {
                newType = TYPE_ASSET;
                newFileName = assetBase;
                ensureDir(assetsDir);
                writeBytesAtomically(new File(assetsDir, assetBase), safeData, false);
                cv.put("storage_type", TYPE_ASSET);
                cv.putNull("v");
                cv.put("file_name", assetBase);
            } else if (safeData.length <= INLINE_THRESHOLD) {
                newType = TYPE_INLINE;
                cv.put("storage_type", TYPE_INLINE);
                cv.put("v", safeData);
                cv.putNull("file_name");
            } else {
                newType = TYPE_FILE;
                newFileName = blobFileNameForKey(key);
                ensureDir(blobsDir);
                writeBytesAtomically(new File(blobsDir, newFileName), safeData, isCriticalDatabaseKey(key));
                cv.put("storage_type", TYPE_FILE);
                cv.putNull("v");
                cv.put("file_name", newFileName);
            }

            db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            cleanupObsoleteFile(oldEntry, newType, newFileName);
        }
    }

    /**
     * Zero-copy native key duplication (e.g. database/database.bin -> database/dbbackup-<ts>.bin).
     * Streams file-backed blobs with a 32 KB buffer directly on disk, using zero JS heap and zero Base64.
     */
    public boolean copyKey(String fromKey, String toKey) throws IOException {
        if (fromKey == null || fromKey.isEmpty() || toKey == null || toKey.isEmpty()) {
            return false;
        }
        if (fromKey.equals(toKey)) {
            return hasKey(fromKey);
        }

        synchronized (writeLock) {
            SQLiteDatabase db = getWritableDatabase();
            int srcType = -1;
            String srcFileName = null;
            byte[] srcInline = null;
            long srcSize = 0L;

            Cursor c = null;
            try {
                c = db.rawQuery(
                    "SELECT storage_type, file_name, size, CASE WHEN storage_type = 0 THEN v ELSE NULL END " +
                    "FROM kv_store WHERE k = ?",
                    new String[]{fromKey}
                );
                if (!c.moveToFirst()) {
                    return false;
                }
                srcType = c.getInt(0);
                srcFileName = c.isNull(1) ? null : c.getString(1);
                srcSize = c.getLong(2);
                if (srcType == TYPE_INLINE) {
                    srcInline = c.isNull(3) ? new byte[0] : c.getBlob(3);
                }
            } finally {
                if (c != null) c.close();
            }

            if (srcType == TYPE_INLINE) {
                putBytes(toKey, srcInline != null ? srcInline : new byte[0]);
                return true;
            }

            File srcFile = null;
            if (srcType == TYPE_FILE && srcFileName != null) {
                srcFile = new File(blobsDir, srcFileName);
            } else if (srcType == TYPE_ASSET && srcFileName != null) {
                srcFile = new File(assetsDir, srcFileName);
            }
            if (srcFile == null || !srcFile.isFile()) {
                return false;
            }

            long actualSize = srcFile.length();
            OldEntry oldTarget = queryOldEntryLocked(db, toKey);
            String targetAssetBase = extractDirectAssetBasename(toKey);
            int newType;
            String newFileName;
            File targetFile;
            boolean durableSync = isCriticalDatabaseKey(toKey);

            if (targetAssetBase != null) {
                newType = TYPE_ASSET;
                newFileName = targetAssetBase;
                ensureDir(assetsDir);
                targetFile = new File(assetsDir, targetAssetBase);
            } else {
                newType = TYPE_FILE;
                newFileName = blobFileNameForKey(toKey);
                ensureDir(blobsDir);
                targetFile = new File(blobsDir, newFileName);
            }

            File siblingTmp = new File(targetFile.getParentFile(), ".tmp_" + UUID.randomUUID().toString() + "_" + targetFile.getName());
            try (FileInputStream fis = new FileInputStream(srcFile);
                 FileOutputStream fos = new FileOutputStream(siblingTmp)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = fis.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                }
                syncOutputStream(fos, durableSync);
            } catch (IOException e) {
                siblingTmp.delete();
                throw e;
            }

            if (!siblingTmp.renameTo(targetFile)) {
                siblingTmp.delete();
                throw new IOException("Atomic copy rename failed for " + targetFile.getName());
            }

            ContentValues cv = new ContentValues();
            cv.put("k", toKey);
            cv.put("size", actualSize > 0 ? actualSize : srcSize);
            cv.put("updated_at", System.currentTimeMillis());
            cv.put("storage_type", newType);
            cv.putNull("v");
            cv.put("file_name", newFileName);
            db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            cleanupObsoleteFile(oldTarget, newType, newFileName);
            return true;
        }
    }

    /**
     * Memory-efficient batch write that decodes and flushes file-backed items one by one
     * instead of holding all decoded byte[] payloads in Java heap simultaneously.
     */
    public int putBatchStreaming(BatchSource source) throws IOException {
        if (source == null || source.size() <= 0) return 0;

        synchronized (writeLock) {
            SQLiteDatabase db = getWritableDatabase();
            int count = source.size();
            String[] keys = new String[count];
            int[] newTypes = new int[count];
            String[] newFileNames = new String[count];
            int[] sizes = new int[count];
            byte[][] inlinePayloads = new byte[count][];
            int validCount = 0;

            for (int i = 0; i < count; i++) {
                String key = source.getKey(i);
                if (key == null || key.isEmpty()) continue;
                byte[] safeData = source.decodeData(i);
                if (safeData == null) safeData = new byte[0];

                keys[i] = key;
                sizes[i] = safeData.length;
                validCount++;

                String assetBase = extractDirectAssetBasename(key);
                if (assetBase != null) {
                    newTypes[i] = TYPE_ASSET;
                    newFileNames[i] = assetBase;
                    ensureDir(assetsDir);
                    writeBytesAtomically(new File(assetsDir, assetBase), safeData, false);
                } else if (safeData.length <= INLINE_THRESHOLD) {
                    newTypes[i] = TYPE_INLINE;
                    newFileNames[i] = null;
                    inlinePayloads[i] = safeData;
                } else {
                    newTypes[i] = TYPE_FILE;
                    String blobName = blobFileNameForKey(key);
                    newFileNames[i] = blobName;
                    ensureDir(blobsDir);
                    writeBytesAtomically(new File(blobsDir, blobName), safeData, isCriticalDatabaseKey(key));
                }
            }

            List<OldEntry> obsoleteOldEntries = new ArrayList<>();
            List<Integer> obsoleteNewTypes = new ArrayList<>();
            List<String> obsoleteNewFiles = new ArrayList<>();

            long now = System.currentTimeMillis();
            db.beginTransaction();
            try {
                for (int i = 0; i < count; i++) {
                    String key = keys[i];
                    if (key == null) continue;
                    OldEntry oldEntry = queryOldEntryLocked(db, key);
                    if (oldEntry != null) {
                        obsoleteOldEntries.add(oldEntry);
                        obsoleteNewTypes.add(newTypes[i]);
                        obsoleteNewFiles.add(newFileNames[i]);
                    }
                    ContentValues cv = new ContentValues();
                    cv.put("k", key);
                    cv.put("size", sizes[i]);
                    cv.put("updated_at", now);
                    cv.put("storage_type", newTypes[i]);
                    if (newTypes[i] == TYPE_INLINE) {
                        cv.put("v", inlinePayloads[i]);
                        cv.putNull("file_name");
                        inlinePayloads[i] = null;
                    } else {
                        cv.putNull("v");
                        cv.put("file_name", newFileNames[i]);
                    }
                    db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }

            for (int i = 0; i < obsoleteOldEntries.size(); i++) {
                cleanupObsoleteFile(obsoleteOldEntries.get(i), obsoleteNewTypes.get(i), obsoleteNewFiles.get(i));
            }
        return validCount;
        }
    }

    /**
     * Streams a single value directly from an InputStream into disk/SQLite using a 64 KB buffer.
     * Peak Java heap stays ~64 KB even for 60+ MB assets or 40+ MB database.bin writes.
     */
    @Override
    public void putStream(String key, InputStream bodyStream, long contentLength) throws IOException {
        if (key == null || key.isEmpty()) {
            throw new IllegalArgumentException("Key is empty");
        }
        String assetBase = extractDirectAssetBasename(key);
        boolean durableSync = isCriticalDatabaseKey(key);

        if (assetBase == null && contentLength >= 0 && contentLength <= INLINE_THRESHOLD) {
            byte[] buf = new byte[(int) contentLength];
            if (contentLength > 0) {
                RisuLocalStorageServer.readFully(bodyStream, buf, 0, (int) contentLength);
            }
            putBytes(key, buf);
            return;
        }

        // Stream directly into sibling temp file in target directory with a 64 KB buffer
        File targetDir;
        File finalTarget;
        int targetType;
        String targetFileName;
        if (assetBase != null) {
            targetType = TYPE_ASSET;
            targetFileName = assetBase;
            targetDir = assetsDir;
            ensureDir(assetsDir);
            finalTarget = new File(assetsDir, assetBase);
        } else {
            targetType = TYPE_FILE;
            targetFileName = blobFileNameForKey(key);
            targetDir = blobsDir;
            ensureDir(blobsDir);
            finalTarget = new File(blobsDir, targetFileName);
        }

        File siblingTmp = new File(targetDir, ".tmp_" + UUID.randomUUID().toString() + "_" + targetFileName);
        long totalWritten = 0L;
        byte[] copyBuf = new byte[65536];
        try (FileOutputStream fos = new FileOutputStream(siblingTmp)) {
            int n;
            while ((n = bodyStream.read(copyBuf)) != -1) {
                if (n > 0) {
                    fos.write(copyBuf, 0, n);
                    totalWritten += n;
                }
            }
            syncOutputStream(fos, durableSync);
        } catch (IOException e) {
            siblingTmp.delete();
            throw e;
        }

        if (contentLength >= 0 && totalWritten != contentLength) {
            siblingTmp.delete();
            throw new IOException("Truncated stream for " + key + " (expected " + contentLength + ", got " + totalWritten + ")");
        }

        // If unknown chunked length turned out tiny for a non-asset key, store inline cleanly
        if (assetBase == null && totalWritten <= INLINE_THRESHOLD) {
            byte[] inlineBytes = new byte[(int) totalWritten];
            if (totalWritten > 0) {
                try (FileInputStream fis = new FileInputStream(siblingTmp)) {
                    RisuLocalStorageServer.readFully(fis, inlineBytes, 0, (int) totalWritten);
                }
            }
            siblingTmp.delete();
            putBytes(key, inlineBytes);
            return;
        }

        synchronized (writeLock) {
            SQLiteDatabase db = getWritableDatabase();
            OldEntry oldEntry = queryOldEntryLocked(db, key);
            if (!siblingTmp.renameTo(finalTarget)) {
                siblingTmp.delete();
                throw new IOException("Atomic rename failed for " + finalTarget.getName());
            }
            ContentValues cv = new ContentValues();
            cv.put("k", key);
            cv.put("size", totalWritten);
            cv.put("updated_at", System.currentTimeMillis());
            cv.put("storage_type", targetType);
            cv.putNull("v");
            cv.put("file_name", targetFileName);
            db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            cleanupObsoleteFile(oldEntry, targetType, targetFileName);
        }
    }

    /**
     * Streams a binary-framed batch ([uint32LE keyLen][utf8 key][uint32LE dataLen][data] x count)
     * directly from socket InputStream to disk with a 64 KB buffer and commits all rows in one SQLite WAL tx.
     */
    @Override
    public int putBatchFromStream(InputStream bodyStream, int count) throws IOException {
        if (count <= 0) return 0;

        String[] keys = new String[count];
        int[] newTypes = new int[count];
        String[] newFileNames = new String[count];
        long[] sizes = new long[count];
        byte[][] inlinePayloads = new byte[count][];
        File[] stagedTemps = new File[count];
        File[] finalTargets = new File[count];
        byte[] copyBuf = new byte[65536];
        int validCount = 0;

        try {
            for (int i = 0; i < count; i++) {
                int keyLen = RisuLocalStorageServer.readUint32LE(bodyStream);
                if (keyLen <= 0 || keyLen > 65536) {
                    throw new IOException("Invalid batch key length: " + keyLen);
                }
                byte[] keyBytes = new byte[keyLen];
                RisuLocalStorageServer.readFully(bodyStream, keyBytes, 0, keyLen);
                String key = new String(keyBytes, StandardCharsets.UTF_8);

                int dataLen = RisuLocalStorageServer.readUint32LE(bodyStream);
                if (dataLen < 0) {
                    throw new IOException("Invalid batch data length: " + dataLen);
                }

                keys[i] = key;
                sizes[i] = dataLen;
                validCount++;

                String assetBase = extractDirectAssetBasename(key);
                if (assetBase != null) {
                    newTypes[i] = TYPE_ASSET;
                    newFileNames[i] = assetBase;
                    ensureDir(assetsDir);
                    File target = new File(assetsDir, assetBase);
                    File tmp = new File(assetsDir, ".tmp_" + UUID.randomUUID().toString() + "_" + assetBase);
                    streamExactToFile(bodyStream, tmp, dataLen, copyBuf, false);
                    stagedTemps[i] = tmp;
                    finalTargets[i] = target;
                } else if (dataLen <= INLINE_THRESHOLD) {
                    newTypes[i] = TYPE_INLINE;
                    newFileNames[i] = null;
                    byte[] data = new byte[dataLen];
                    if (dataLen > 0) {
                        RisuLocalStorageServer.readFully(bodyStream, data, 0, dataLen);
                    }
                    inlinePayloads[i] = data;
                } else {
                    newTypes[i] = TYPE_FILE;
                    String blobName = blobFileNameForKey(key);
                    newFileNames[i] = blobName;
                    ensureDir(blobsDir);
                    File target = new File(blobsDir, blobName);
                    File tmp = new File(blobsDir, ".tmp_" + UUID.randomUUID().toString() + "_" + blobName);
                    streamExactToFile(bodyStream, tmp, dataLen, copyBuf, isCriticalDatabaseKey(key));
                    stagedTemps[i] = tmp;
                    finalTargets[i] = target;
                }
            }

            synchronized (writeLock) {
                SQLiteDatabase db = getWritableDatabase();
                for (int i = 0; i < count; i++) {
                    if (stagedTemps[i] != null && finalTargets[i] != null) {
                        if (!stagedTemps[i].renameTo(finalTargets[i])) {
                            throw new IOException("Atomic batch rename failed for " + finalTargets[i].getName());
                        }
                        stagedTemps[i] = null;
                    }
                }

                List<OldEntry> obsoleteOldEntries = new ArrayList<>();
                List<Integer> obsoleteNewTypes = new ArrayList<>();
                List<String> obsoleteNewFiles = new ArrayList<>();

                long now = System.currentTimeMillis();
                db.beginTransaction();
                try {
                    for (int i = 0; i < count; i++) {
                        String key = keys[i];
                        if (key == null) continue;
                        OldEntry oldEntry = queryOldEntryLocked(db, key);
                        if (oldEntry != null) {
                            obsoleteOldEntries.add(oldEntry);
                            obsoleteNewTypes.add(newTypes[i]);
                            obsoleteNewFiles.add(newFileNames[i]);
                        }
                        ContentValues cv = new ContentValues();
                        cv.put("k", key);
                        cv.put("size", sizes[i]);
                        cv.put("updated_at", now);
                        cv.put("storage_type", newTypes[i]);
                        if (newTypes[i] == TYPE_INLINE) {
                            cv.put("v", inlinePayloads[i]);
                            cv.putNull("file_name");
                            inlinePayloads[i] = null;
                        } else {
                            cv.putNull("v");
                            cv.put("file_name", newFileNames[i]);
                        }
                        db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }

                for (int i = 0; i < obsoleteOldEntries.size(); i++) {
                    cleanupObsoleteFile(obsoleteOldEntries.get(i), obsoleteNewTypes.get(i), obsoleteNewFiles.get(i));
                }
            }

            return validCount;
        } catch (IOException | RuntimeException e) {
            for (File tmp : stagedTemps) {
                if (tmp != null && tmp.exists()) {
                    tmp.delete();
                }
            }
            throw e;
        }
    }

    private static void streamExactToFile(
        InputStream in,
        File target,
        int dataLen,
        byte[] copyBuf,
        boolean durableSync
    ) throws IOException {
        try (FileOutputStream fos = new FileOutputStream(target)) {
            int remaining = dataLen;
            while (remaining > 0) {
                int toRead = Math.min(copyBuf.length, remaining);
                int n = in.read(copyBuf, 0, toRead);
                if (n == -1) {
                    throw new IOException("Unexpected EOF while streaming batch item (" + remaining + " bytes left)");
                }
                fos.write(copyBuf, 0, n);
                remaining -= n;
            }
            syncOutputStream(fos, durableSync);
        } catch (IOException e) {
            target.delete();
            throw e;
        }
    }

    /**
     * Writes multiple key/value entries inside a single SQLite transaction.
     * Massively accelerates local backup restores and bulk asset imports.
     */
    public void putBatch(List<BatchItem> items) throws IOException {
        if (items == null || items.isEmpty()) return;

        synchronized (writeLock) {
            SQLiteDatabase db = getWritableDatabase();
            List<OldEntry> obsoleteOldEntries = new ArrayList<>();
            List<Integer> obsoleteNewTypes = new ArrayList<>();
            List<String> obsoleteNewFiles = new ArrayList<>();

            // Stage file-backed payloads atomically on disk before starting DB transaction
            int count = items.size();
            int[] newTypes = new int[count];
            String[] newFileNames = new String[count];

            for (int i = 0; i < count; i++) {
                BatchItem item = items.get(i);
                if (item == null || item.key == null || item.key.isEmpty()) continue;
                byte[] safeData = item.data != null ? item.data : new byte[0];
                String assetBase = extractDirectAssetBasename(item.key);
                if (assetBase != null) {
                    newTypes[i] = TYPE_ASSET;
                    newFileNames[i] = assetBase;
                    ensureDir(assetsDir);
                    writeBytesAtomically(new File(assetsDir, assetBase), safeData, false);
                } else if (safeData.length <= INLINE_THRESHOLD) {
                    newTypes[i] = TYPE_INLINE;
                    newFileNames[i] = null;
                } else {
                    newTypes[i] = TYPE_FILE;
                    String blobName = blobFileNameForKey(item.key);
                    newFileNames[i] = blobName;
                    ensureDir(blobsDir);
                    writeBytesAtomically(new File(blobsDir, blobName), safeData, isCriticalDatabaseKey(item.key));
                }
            }

            long now = System.currentTimeMillis();
            db.beginTransaction();
            try {
                for (int i = 0; i < count; i++) {
                    BatchItem item = items.get(i);
                    if (item == null || item.key == null || item.key.isEmpty()) continue;
                    byte[] safeData = item.data != null ? item.data : new byte[0];
                    OldEntry oldEntry = queryOldEntryLocked(db, item.key);
                    if (oldEntry != null) {
                        obsoleteOldEntries.add(oldEntry);
                        obsoleteNewTypes.add(newTypes[i]);
                        obsoleteNewFiles.add(newFileNames[i]);
                    }
                    ContentValues cv = new ContentValues();
                    cv.put("k", item.key);
                    cv.put("size", safeData.length);
                    cv.put("updated_at", now);
                    cv.put("storage_type", newTypes[i]);
                    if (newTypes[i] == TYPE_INLINE) {
                        cv.put("v", safeData);
                        cv.putNull("file_name");
                    } else {
                        cv.putNull("v");
                        cv.put("file_name", newFileNames[i]);
                    }
                    db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }

            for (int i = 0; i < obsoleteOldEntries.size(); i++) {
                cleanupObsoleteFile(obsoleteOldEntries.get(i), obsoleteNewTypes.get(i), obsoleteNewFiles.get(i));
            }
        }
    }

    public String openWriteStream(String key) throws IOException {
        if (key == null || key.isEmpty()) {
            throw new IllegalArgumentException("Key is empty");
        }
        ensureDir(stagingDir);
        String streamId = UUID.randomUUID().toString();
        File tmp = new File(stagingDir, "stream_" + streamId + ".tmp");
        FileOutputStream fos = new FileOutputStream(tmp);
        activeWrites.put(streamId, new StagingHandle(key, tmp, fos));
        return streamId;
    }

    public void appendWriteStream(String streamId, byte[] chunk) throws IOException {
        StagingHandle handle = activeWrites.get(streamId);
        if (handle == null) {
            throw new IOException("Unknown SQLite write stream: " + streamId);
        }
        if (chunk != null && chunk.length > 0) {
            synchronized (handle) {
                handle.out.write(chunk);
                handle.totalBytes += chunk.length;
            }
        }
    }

    public void commitWriteStream(String streamId) throws IOException {
        StagingHandle handle = activeWrites.remove(streamId);
        if (handle == null) {
            throw new IOException("Unknown SQLite write stream: " + streamId);
        }
        String key = handle.key;
        boolean durableSync = isCriticalDatabaseKey(key);
        long totalBytes;
        synchronized (handle) {
            try {
                syncOutputStream(handle.out, durableSync);
            } finally {
                handle.out.close();
            }
            totalBytes = handle.totalBytes;
        }

        String assetBase = extractDirectAssetBasename(key);

        try {
            synchronized (writeLock) {
                SQLiteDatabase db = getWritableDatabase();
                OldEntry oldEntry = queryOldEntryLocked(db, key);
                ContentValues cv = new ContentValues();
                cv.put("k", key);
                cv.put("size", totalBytes);
                cv.put("updated_at", System.currentTimeMillis());

                int newType;
                String newFileName = null;

                if (assetBase != null) {
                    newType = TYPE_ASSET;
                    newFileName = assetBase;
                    ensureDir(assetsDir);
                    atomicMoveFile(handle.tempFile, new File(assetsDir, assetBase), false);
                    cv.put("storage_type", TYPE_ASSET);
                    cv.putNull("v");
                    cv.put("file_name", assetBase);
                } else if (totalBytes <= INLINE_THRESHOLD) {
                    newType = TYPE_INLINE;
                    byte[] bytes = new byte[(int) totalBytes];
                    if (totalBytes > 0) {
                        try (FileInputStream fis = new FileInputStream(handle.tempFile)) {
                            int offset = 0;
                            while (offset < bytes.length) {
                                int n = fis.read(bytes, offset, bytes.length - offset);
                                if (n == -1) break;
                                offset += n;
                            }
                        }
                    }
                    handle.tempFile.delete();
                    cv.put("storage_type", TYPE_INLINE);
                    cv.put("v", bytes);
                    cv.putNull("file_name");
                } else {
                    newType = TYPE_FILE;
                    newFileName = blobFileNameForKey(key);
                    ensureDir(blobsDir);
                    atomicMoveFile(handle.tempFile, new File(blobsDir, newFileName), durableSync);
                    cv.put("storage_type", TYPE_FILE);
                    cv.putNull("v");
                    cv.put("file_name", newFileName);
                }

                db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                cleanupObsoleteFile(oldEntry, newType, newFileName);
            }
        } catch (IOException | RuntimeException e) {
            handle.tempFile.delete();
            throw e;
        }
    }

    public void abortWriteStream(String streamId) {
        StagingHandle handle = activeWrites.remove(streamId);
        if (handle == null) return;
        synchronized (handle) {
            try {
                handle.out.close();
            } catch (Exception ignored) {
            }
        }
        try {
            handle.tempFile.delete();
        } catch (Exception ignored) {
        }
    }

    public ReadResult openRead(String key) {
        if (key == null || key.isEmpty()) return null;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = null;
        try {
            c = db.rawQuery(
                "SELECT storage_type, file_name, size, CASE WHEN storage_type = 0 THEN v ELSE NULL END " +
                "FROM kv_store WHERE k = ?",
                new String[]{key}
            );
            if (!c.moveToFirst()) {
                return null;
            }
            int type = c.getInt(0);
            String fileName = c.isNull(1) ? null : c.getString(1);
            long size = c.getLong(2);

            if (type == TYPE_INLINE) {
                byte[] data = c.isNull(3) ? new byte[0] : c.getBlob(3);
                return new ReadResult(new ByteArrayInputStream(data), data.length);
            } else if (type == TYPE_FILE && fileName != null) {
                File f = new File(blobsDir, fileName);
                if (f.exists() && f.isFile()) {
                    return new ReadResult(new FileInputStream(f), f.length());
                }
                return null;
            } else if (type == TYPE_ASSET && fileName != null) {
                File f = new File(assetsDir, fileName);
                if (f.exists() && f.isFile()) {
                    return new ReadResult(new FileInputStream(f), f.length());
                }
                return null;
            }
            return null;
        } catch (Exception e) {
            Log.e(TAG, "openRead failed for key: " + key, e);
            return null;
        } finally {
            if (c != null) c.close();
        }
    }

    public boolean hasKey(String key) {
        if (key == null || key.isEmpty()) return false;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT storage_type, file_name FROM kv_store WHERE k = ?", new String[]{key});
            if (!c.moveToFirst()) {
                return false;
            }
            int type = c.getInt(0);
            String fileName = c.isNull(1) ? null : c.getString(1);
            if (type == TYPE_INLINE) return true;
            if (type == TYPE_FILE && fileName != null) {
                return new File(blobsDir, fileName).isFile();
            }
            if (type == TYPE_ASSET && fileName != null) {
                return new File(assetsDir, fileName).isFile();
            }
            return false;
        } finally {
            if (c != null) c.close();
        }
    }

    private static String computePrefixUpperBound(String prefix) {
        if (prefix == null || prefix.isEmpty()) return null;
        int len = prefix.length();
        char last = prefix.charAt(len - 1);
        if (last == Character.MAX_VALUE) {
            return null;
        }
        return prefix.substring(0, len - 1) + (char) (last + 1);
    }

    public List<String> listKeys(String prefix) {
        List<String> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = null;
        try {
            if (prefix == null || prefix.isEmpty()) {
                c = db.rawQuery("SELECT k FROM kv_store", null);
                while (c.moveToNext()) {
                    out.add(c.getString(0));
                }
            } else {
                String upper = computePrefixUpperBound(prefix);
                if (upper != null) {
                    c = db.rawQuery("SELECT k FROM kv_store WHERE k >= ? AND k < ?", new String[]{prefix, upper});
                    while (c.moveToNext()) {
                        out.add(c.getString(0));
                    }
                } else {
                    c = db.rawQuery("SELECT k FROM kv_store WHERE k >= ?", new String[]{prefix});
                    while (c.moveToNext()) {
                        String k = c.getString(0);
                        if (k != null && k.startsWith(prefix)) {
                            out.add(k);
                        }
                    }
                }
            }
        } finally {
            if (c != null) c.close();
        }
        return out;
    }

    public List<KeySize> listKeysWithSizes(String prefix) {
        List<KeySize> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = null;
        try {
            if (prefix == null || prefix.isEmpty()) {
                c = db.rawQuery("SELECT k, size FROM kv_store", null);
                while (c.moveToNext()) {
                    out.add(new KeySize(c.getString(0), c.getLong(1)));
                }
            } else {
                String upper = computePrefixUpperBound(prefix);
                if (upper != null) {
                    c = db.rawQuery("SELECT k, size FROM kv_store WHERE k >= ? AND k < ?", new String[]{prefix, upper});
                    while (c.moveToNext()) {
                        out.add(new KeySize(c.getString(0), c.getLong(1)));
                    }
                } else {
                    c = db.rawQuery("SELECT k, size FROM kv_store WHERE k >= ?", new String[]{prefix});
                    while (c.moveToNext()) {
                        String k = c.getString(0);
                        if (k != null && k.startsWith(prefix)) {
                            out.add(new KeySize(k, c.getLong(1)));
                        }
                    }
                }
            }
        } finally {
            if (c != null) c.close();
        }
        return out;
    }

    public void remove(String key) {
        if (key == null || key.isEmpty()) return;
        synchronized (writeLock) {
            SQLiteDatabase db = getWritableDatabase();
            OldEntry oldEntry = queryOldEntryLocked(db, key);
            db.delete("kv_store", "k = ?", new String[]{key});
            if (oldEntry != null && oldEntry.fileName != null) {
                try {
                    if (oldEntry.type == TYPE_FILE) {
                        File f = new File(blobsDir, oldEntry.fileName);
                        if (f.exists()) f.delete();
                    } else if (oldEntry.type == TYPE_ASSET) {
                        File f = new File(assetsDir, oldEntry.fileName);
                        if (f.exists()) f.delete();
                    }
                } catch (Exception ignored) {
                }
            }
        }
    }
}
