package org.androidrisuai.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.util.Arrays;
import java.util.Comparator;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Generates and disk-caches downscaled WebP thumbnails for /api/asset/<hex>?thumb=<px>.
 *
 * Keeping thumbnails at 128-320px instead of full 2048x2048+ originals cuts WebView bitmap/GPU RAM
 * by 50x-600x in bot lists, asset tables, and the asset gallery while keeping full-res originals
 * untouched in chats, lightbox preview, downloads, and backups.
 */
final class AssetThumbnailHelper {

    static final int MIN_THUMB_PX = 64;
    static final int MAX_THUMB_PX = 512;
    private static final long MAX_CACHE_BYTES = 40L * 1024L * 1024L;
    private static final int MAX_CACHE_FILES = 1500;

    // Limit concurrent native Bitmap decodes so scrolling a cold list of 100+ items never spikes Java heap
    private static final Semaphore DECODE_SEMAPHORE = new Semaphore(2);
    private static final AtomicInteger missCounter = new AtomicInteger(0);

    private AssetThumbnailHelper() {}

    static int parseThumbSize(String raw) {
        if (raw == null || raw.isEmpty()) {
            return 0;
        }
        try {
            int parsed = Integer.parseInt(raw.trim());
            if (parsed <= 0) {
                return 0;
            }
            if (parsed < MIN_THUMB_PX) return MIN_THUMB_PX;
            if (parsed > MAX_THUMB_PX) return MAX_THUMB_PX;
            return parsed;
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    static boolean isDownscalableMime(String mime) {
        if (mime == null) return false;
        return "image/png".equals(mime)
            || "image/jpeg".equals(mime)
            || "image/webp".equals(mime);
    }

    static int computeInSampleSize(int srcWidth, int srcHeight, int reqMaxDim) {
        if (srcWidth <= 0 || srcHeight <= 0 || reqMaxDim <= 0) {
            return 1;
        }
        int inSampleSize = 1;
        int maxDim = Math.max(srcWidth, srcHeight);
        while ((maxDim / (inSampleSize * 2)) >= reqMaxDim) {
            inSampleSize *= 2;
        }
        return inSampleSize;
    }

    static int[] computeScaledDimensions(int srcWidth, int srcHeight, int reqMaxDim) {
        if (srcWidth <= 0 || srcHeight <= 0 || reqMaxDim <= 0) {
            return new int[]{Math.max(1, srcWidth), Math.max(1, srcHeight)};
        }
        int maxDim = Math.max(srcWidth, srcHeight);
        if (maxDim <= reqMaxDim) {
            return new int[]{srcWidth, srcHeight};
        }
        double scale = (double) reqMaxDim / (double) maxDim;
        int outW = Math.max(1, (int) Math.round(srcWidth * scale));
        int outH = Math.max(1, (int) Math.round(srcHeight * scale));
        return new int[]{outW, outH};
    }

    static File getOrCreateThumbnail(File cacheRoot, File sourceFile, String sourceMime, int reqMaxDim) {
        if (cacheRoot == null || sourceFile == null || !sourceFile.isFile() || reqMaxDim <= 0) {
            return null;
        }
        if (!isDownscalableMime(sourceMime)) {
            return null;
        }
        // Skip tiny files (< 16 KB) that are already lightweight thumbnails/icons
        if (sourceFile.length() <= 16 * 1024) {
            return null;
        }

        File thumbDir = new File(cacheRoot, "risu_thumbs");
        if (!thumbDir.exists()) {
            thumbDir.mkdirs();
        }
        File thumbFile = new File(thumbDir, reqMaxDim + "_" + sourceFile.getName() + ".webp");
        if (thumbFile.isFile() && thumbFile.length() > 0 && thumbFile.lastModified() >= sourceFile.lastModified()) {
            return thumbFile;
        }

        boolean acquired = false;
        Bitmap decoded = null;
        Bitmap scaled = null;
        File tmpFile = null;
        try {
            DECODE_SEMAPHORE.acquire();
            acquired = true;

            // Re-check cache after acquiring semaphore in case a concurrent request just finished it
            if (thumbFile.isFile() && thumbFile.length() > 0 && thumbFile.lastModified() >= sourceFile.lastModified()) {
                return thumbFile;
            }

            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(sourceFile.getAbsolutePath(), bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                return null;
            }
            if (Math.max(bounds.outWidth, bounds.outHeight) <= reqMaxDim) {
                return null;
            }

            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, reqMaxDim);
            opts.inPreferredConfig = "image/jpeg".equals(sourceMime)
                ? Bitmap.Config.RGB_565
                : Bitmap.Config.ARGB_8888;
            decoded = BitmapFactory.decodeFile(sourceFile.getAbsolutePath(), opts);
            if (decoded == null) {
                return null;
            }

            int[] dims = computeScaledDimensions(decoded.getWidth(), decoded.getHeight(), reqMaxDim);
            Bitmap outputBitmap = decoded;
            if (dims[0] < decoded.getWidth() || dims[1] < decoded.getHeight()) {
                scaled = Bitmap.createScaledBitmap(decoded, dims[0], dims[1], true);
                if (scaled != decoded) {
                    decoded.recycle();
                    decoded = null;
                }
                outputBitmap = scaled;
            }

            tmpFile = new File(thumbDir, ".tmp_" + UUID.randomUUID().toString() + ".webp");
            Bitmap.CompressFormat format = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? Bitmap.CompressFormat.WEBP_LOSSY
                : Bitmap.CompressFormat.WEBP;
            try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                if (!outputBitmap.compress(format, 82, fos)) {
                    tmpFile.delete();
                    return null;
                }
                fos.flush();
            }

            if (!tmpFile.renameTo(thumbFile)) {
                tmpFile.delete();
                return null;
            }
            tmpFile = null;

            if ((missCounter.incrementAndGet() & 63) == 0) {
                pruneThumbnailCache(cacheRoot, MAX_CACHE_BYTES, MAX_CACHE_FILES);
            }
            return thumbFile;
        } catch (OutOfMemoryError | Exception ignored) {
            if (tmpFile != null) {
                try { tmpFile.delete(); } catch (Exception ignoreDel) {}
            }
            return null;
        } finally {
            if (scaled != null && !scaled.isRecycled()) {
                try { scaled.recycle(); } catch (Exception ignored) {}
            }
            if (decoded != null && !decoded.isRecycled()) {
                try { decoded.recycle(); } catch (Exception ignored) {}
            }
            if (acquired) {
                DECODE_SEMAPHORE.release();
            }
        }
    }

    static void pruneThumbnailCache(File cacheRoot, long maxBytes, int maxFiles) {
        if (cacheRoot == null) return;
        File thumbDir = new File(cacheRoot, "risu_thumbs");
        if (!thumbDir.isDirectory()) return;
        File[] files = thumbDir.listFiles();
        if (files == null || files.length == 0) return;

        long totalBytes = 0L;
        int fileCount = 0;
        for (File f : files) {
            if (f != null && f.isFile()) {
                if (f.getName().startsWith(".tmp_")) {
                    try { f.delete(); } catch (Exception ignored) {}
                    continue;
                }
                totalBytes += f.length();
                fileCount++;
            }
        }
        if (totalBytes <= maxBytes && fileCount <= maxFiles) {
            return;
        }

        Arrays.sort(files, Comparator.comparingLong(f -> f != null ? f.lastModified() : 0L));
        long targetBytes = (maxBytes * 3L) / 4L;
        int targetFiles = (maxFiles * 3) / 4;
        for (File f : files) {
            if (totalBytes <= targetBytes && fileCount <= targetFiles) {
                break;
            }
            if (f != null && f.isFile()) {
                long len = f.length();
                if (f.delete()) {
                    totalBytes -= len;
                    fileCount--;
                }
            }
        }
    }
}
