package org.androidrisuai.app;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;

/**
 * Pure-Java HTTP Range (RFC 7233) parser and O(1)-seek bounded File InputStream
 * so large Android assets (e.g. 60+ MB videos/audio) stream cleanly with HTTP 206
 * without buffering the entire file into WebView renderer RAM.
 */
public final class AssetRangeHelper {

    public static final class ByteRange {
        public final long start;
        public final long end;
        public final long total;
        public final boolean satisfiable;

        public ByteRange(long start, long end, long total, boolean satisfiable) {
            this.start = start;
            this.end = end;
            this.total = total;
            this.satisfiable = satisfiable;
        }

        public long length() {
            return satisfiable ? (end - start + 1L) : 0L;
        }
    }

    private AssetRangeHelper() {}

    /**
     * Parses a single HTTP "Range: bytes=..." header value against totalSize.
     * Returns null if header is absent or not a "bytes=" range.
     * Returns a ByteRange with satisfiable=false if the range cannot be satisfied (HTTP 416).
     */
    public static ByteRange parseRange(String rangeHeader, long totalSize) {
        if (rangeHeader == null) return null;
        String trimmed = rangeHeader.trim();
        if (!trimmed.regionMatches(true, 0, "bytes=", 0, 6)) {
            return null;
        }
        if (totalSize <= 0) {
            return new ByteRange(0, -1, totalSize, false);
        }
        String spec = trimmed.substring(6).trim();
        int comma = spec.indexOf(',');
        if (comma >= 0) {
            // Serve the first range spec (standard for HTML5 media streaming)
            spec = spec.substring(0, comma).trim();
        }
        int dash = spec.indexOf('-');
        if (dash < 0) {
            return new ByteRange(0, -1, totalSize, false);
        }
        String startPart = spec.substring(0, dash).trim();
        String endPart = spec.substring(dash + 1).trim();

        try {
            long start;
            long end;
            if (startPart.isEmpty()) {
                if (endPart.isEmpty()) {
                    return new ByteRange(0, -1, totalSize, false);
                }
                long suffixLen = Long.parseLong(endPart);
                if (suffixLen <= 0) {
                    return new ByteRange(0, -1, totalSize, false);
                }
                start = Math.max(0L, totalSize - suffixLen);
                end = totalSize - 1L;
            } else {
                start = Long.parseLong(startPart);
                if (start < 0 || start >= totalSize) {
                    return new ByteRange(0, -1, totalSize, false);
                }
                if (endPart.isEmpty()) {
                    end = totalSize - 1L;
                } else {
                    end = Long.parseLong(endPart);
                    if (end < start) {
                        return new ByteRange(0, -1, totalSize, false);
                    }
                    if (end >= totalSize) {
                        end = totalSize - 1L;
                    }
                }
            }
            return new ByteRange(start, end, totalSize, true);
        } catch (NumberFormatException e) {
            return new ByteRange(0, -1, totalSize, false);
        }
    }

    /**
     * Seeks directly to {@code start} via RandomAccessFile and streams at most {@code length} bytes.
     */
    public static final class BoundedFileInputStream extends InputStream {
        private final RandomAccessFile raf;
        private long remaining;

        public BoundedFileInputStream(File file, long start, long length) throws IOException {
            if (start < 0) {
                throw new IllegalArgumentException("Negative start offset: " + start);
            }
            this.raf = new RandomAccessFile(file, "r");
            try {
                if (start > 0) {
                    this.raf.seek(start);
                }
                this.remaining = Math.max(0L, length);
            } catch (IOException e) {
                try { this.raf.close(); } catch (IOException ignored) {}
                throw e;
            }
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = raf.read();
            if (b != -1) remaining--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (len == 0) return 0;
            if (remaining <= 0) return -1;
            int toRead = (int) Math.min(len, remaining);
            int n = raf.read(b, off, toRead);
            if (n > 0) remaining -= n;
            return n;
        }

        @Override
        public long skip(long n) throws IOException {
            if (n <= 0 || remaining <= 0) return 0L;
            long toSkip = Math.min(n, remaining);
            long cur = raf.getFilePointer();
            long fileLen = raf.length();
            long maxSkip = Math.max(0L, Math.min(toSkip, fileLen - cur));
            if (maxSkip > 0) {
                raf.seek(cur + maxSkip);
                remaining -= maxSkip;
            }
            return maxSkip;
        }

        @Override
        public void close() throws IOException {
            raf.close();
        }
    }
}
