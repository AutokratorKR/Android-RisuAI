package org.androidrisuai.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AssetThumbnailHelperTest {

    @Test
    public void parseThumbSize_clampsValidValuesAndRejectsInvalid() {
        assertEquals(0, AssetThumbnailHelper.parseThumbSize(null));
        assertEquals(0, AssetThumbnailHelper.parseThumbSize(""));
        assertEquals(0, AssetThumbnailHelper.parseThumbSize("abc"));
        assertEquals(0, AssetThumbnailHelper.parseThumbSize("-10"));
        assertEquals(AssetThumbnailHelper.MIN_THUMB_PX, AssetThumbnailHelper.parseThumbSize("16"));
        assertEquals(128, AssetThumbnailHelper.parseThumbSize("128"));
        assertEquals(320, AssetThumbnailHelper.parseThumbSize("320"));
        assertEquals(AssetThumbnailHelper.MAX_THUMB_PX, AssetThumbnailHelper.parseThumbSize("2048"));
    }

    @Test
    public void isDownscalableMime_allowsStaticRastersAndSkipsAnimatedOrNonImages() {
        assertTrue(AssetThumbnailHelper.isDownscalableMime("image/png"));
        assertTrue(AssetThumbnailHelper.isDownscalableMime("image/jpeg"));
        assertTrue(AssetThumbnailHelper.isDownscalableMime("image/webp"));
        assertFalse(AssetThumbnailHelper.isDownscalableMime("image/gif"));
        assertFalse(AssetThumbnailHelper.isDownscalableMime("image/svg+xml"));
        assertFalse(AssetThumbnailHelper.isDownscalableMime("image/avif"));
        assertFalse(AssetThumbnailHelper.isDownscalableMime("video/mp4"));
        assertFalse(AssetThumbnailHelper.isDownscalableMime(null));
    }

    @Test
    public void computeInSampleSize_returnsPowerOfTwoWithoutOverShrinking() {
        assertEquals(1, AssetThumbnailHelper.computeInSampleSize(128, 128, 128));
        assertEquals(1, AssetThumbnailHelper.computeInSampleSize(200, 150, 128));
        assertEquals(2, AssetThumbnailHelper.computeInSampleSize(512, 512, 256));
        assertEquals(8, AssetThumbnailHelper.computeInSampleSize(2048, 2048, 256));
        assertEquals(16, AssetThumbnailHelper.computeInSampleSize(4096, 2048, 256));
    }

    @Test
    public void computeScaledDimensions_preservesAspectRatio() {
        assertArrayEquals(new int[]{128, 128}, AssetThumbnailHelper.computeScaledDimensions(1024, 1024, 128));
        assertArrayEquals(new int[]{160, 320}, AssetThumbnailHelper.computeScaledDimensions(1000, 2000, 320));
        assertArrayEquals(new int[]{200, 100}, AssetThumbnailHelper.computeScaledDimensions(200, 100, 320));
    }
}
