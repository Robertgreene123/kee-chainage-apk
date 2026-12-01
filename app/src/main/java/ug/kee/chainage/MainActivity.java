package ug.kee.chainage;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;
import androidx.exifinterface.media.ExifInterface;
import androidx.webkit.WebViewAssetLoader;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Ultra-lean pure-Java Android host for KEE Chainage Earth v7.
 * - Zero Google Play Services dependency (works on all budget/Huawei/Itel/Tecno/Infinix phones).
 * - Serves all 672 pre-bundled high-detail satellite tiles locally via WebViewAssetLoader.
 * - Pushes native OS GPS fixes (with travel bearing & satellite clock) into the map engine.
 * - Launches phone's built-in Camera, burns Date + Time + Chainage stamp offline via Canvas,
 *   saves cleanly into Gallery (Pictures/KEE Chainage/), and supports 1-tap Share to WhatsApp.
 */
public class MainActivity extends Activity implements LocationListener {

    private static final int REQ_LOCATION = 1001;
    private static final int REQ_CAMERA = 1002;
    private static final int REQ_STORAGE = 1003;
    private static final String ENTRY_URL = "https://appassets.androidplatform.net/assets/www/index.html";

    private WebView webView;
    private LocationManager locationManager;
    private boolean pageReady = false;
    private Location lastGpsLocation = null;
    private long lastGpsFixElapsedMs = 0L;
    private long lastGpsUtcTimeMs = 0L;
    private Location pendingLocation = null;

    // Camera capture & stamping state
    private File tempCaptureFile = null;
    private String pendingStampText = "Km0+000";
    private String pendingCodeBadge = "";
    private String pendingAccentHex = "#F59E0B";
    private Uri lastSavedPhotoUri = null;
    private String lastSavedMime = "image/jpeg";
    private String queuedPhotoSavedStamp = null;
    private String queuedPhotoSavedFile = null;
    private String queuedPhotoError = null;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (savedInstanceState != null) {
            String savedPath = savedInstanceState.getString("tempCapturePath");
            if (savedPath != null && !savedPath.isEmpty()) {
                tempCaptureFile = new File(savedPath);
            }
            pendingStampText = savedInstanceState.getString("pendingStampText", "Km0+000");
            pendingCodeBadge = savedInstanceState.getString("pendingCodeBadge", "");
            pendingAccentHex = savedInstanceState.getString("pendingAccentHex", "#F59E0B");
            lastGpsUtcTimeMs = savedInstanceState.getLong("lastGpsUtcTimeMs", 0L);
            lastGpsFixElapsedMs = savedInstanceState.getLong("lastGpsFixElapsedMs", 0L);
            String savedUriStr = savedInstanceState.getString("lastSavedPhotoUri");
            if (savedUriStr != null && !savedUriStr.isEmpty()) {
                lastSavedPhotoUri = Uri.parse(savedUriStr);
            }
        }

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF0B1220);
        setContentView(webView);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setCacheMode(WebSettings.LOAD_NO_CACHE);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "appassets.androidplatform.net".equals(uri.getHost())) {
                    return assetLoader.shouldInterceptRequest(uri);
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Offline", null, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                if (pendingLocation != null) {
                    pushLocationToJs(pendingLocation);
                }
                if (queuedPhotoSavedStamp != null) {
                    String st = queuedPhotoSavedStamp;
                    String fn = queuedPhotoSavedFile != null ? queuedPhotoSavedFile : "";
                    queuedPhotoSavedStamp = null;
                    queuedPhotoSavedFile = null;
                    notifyPhotoSaved(st, fn);
                } else if (queuedPhotoError != null) {
                    String err = queuedPhotoError;
                    queuedPhotoError = null;
                    notifyPhotoError(err);
                }
                checkAndStartLocation();
            }
        });

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.loadUrl(ENTRY_URL);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (tempCaptureFile != null) {
            outState.putString("tempCapturePath", tempCaptureFile.getAbsolutePath());
        }
        outState.putString("pendingStampText", pendingStampText);
        outState.putString("pendingCodeBadge", pendingCodeBadge);
        outState.putString("pendingAccentHex", pendingAccentHex);
        outState.putLong("lastGpsUtcTimeMs", lastGpsUtcTimeMs);
        outState.putLong("lastGpsFixElapsedMs", lastGpsFixElapsedMs);
        if (lastSavedPhotoUri != null) {
            outState.putString("lastSavedPhotoUri", lastSavedPhotoUri.toString());
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (pageReady) {
            checkAndStartLocation();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        stopLocationUpdates();
    }

    @Override
    protected void onDestroy() {
        stopLocationUpdates();
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void checkAndStartLocation() {
        if (!hasLocationPermission()) {
            pushStatusToJs("denied", "Tap below and allow Location to show live chainage.");
            requestPermissions(
                    new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                    },
                    REQ_LOCATION
            );
            return;
        }
        startLocationUpdates();
    }

    @SuppressLint("MissingPermission")
    private void startLocationUpdates() {
        if (locationManager == null || !hasLocationPermission()) return;

        boolean gpsEnabled = false;
        boolean netEnabled = false;
        try {
            gpsEnabled = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
        } catch (Exception ignored) {}
        try {
            netEnabled = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (Exception ignored) {}

        if (!gpsEnabled && !netEnabled) {
            pushStatusToJs("gps_off", "Phone GPS is OFF. Tap below to switch Location ON.");
            return;
        }

        stopLocationUpdates();
        pushStatusToJs("searching", "Finding GPS satellites…");

        if (gpsEnabled) {
            try {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this);
                Location last = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                if (last != null && (System.currentTimeMillis() - last.getTime()) < 180_000L) {
                    onLocationChanged(last);
                }
            } catch (Exception ignored) {}
        }

        if (netEnabled) {
            try {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2500L, 0f, this);
                Location lastNet = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                if (lastGpsLocation == null && lastNet != null && (System.currentTimeMillis() - lastNet.getTime()) < 120_000L) {
                    onLocationChanged(lastNet);
                }
            } catch (Exception ignored) {}
        }
    }

    private void stopLocationUpdates() {
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onLocationChanged(Location location) {
        if (location == null) return;
        long now = SystemClock.elapsedRealtime();

        if (LocationManager.GPS_PROVIDER.equals(location.getProvider())) {
            lastGpsLocation = location;
            lastGpsFixElapsedMs = now;
            if (location.getTime() > 1_577_836_800_000L) { // sanity > 2020-01-01
                lastGpsUtcTimeMs = location.getTime();
            }
            pushLocationToJs(location);
        } else {
            if (lastGpsLocation == null || (now - lastGpsFixElapsedMs) > 12_000L) {
                pushLocationToJs(location);
            }
        }
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {
        if (LocationManager.GPS_PROVIDER.equals(provider)) {
            startLocationUpdates();
        }
    }

    @Override
    public void onProviderDisabled(String provider) {
        if (LocationManager.GPS_PROVIDER.equals(provider)) {
            pushStatusToJs("gps_off", "Phone GPS is OFF. Tap below to switch Location ON.");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_LOCATION) {
            if (hasLocationPermission()) {
                startLocationUpdates();
            } else {
                pushStatusToJs("denied", "Location permission is required. Tap below to allow.");
            }
        } else if (requestCode == REQ_STORAGE) {
            launchNativeCamera(true);
        }
    }

    private void pushLocationToJs(final Location loc) {
        pendingLocation = loc;
        if (!pageReady || webView == null) return;
        final float acc = loc.hasAccuracy() ? loc.getAccuracy() : 25.0f;
        final float brg = loc.hasBearing() ? loc.getBearing() : -1.0f;
        final float spd = loc.hasSpeed() ? loc.getSpeed() : 0.0f;
        final String js = String.format(
                Locale.US,
                "window.onNativeGps && window.onNativeGps(%.7f, %.7f, %.1f, %.1f, %.2f);",
                loc.getLatitude(),
                loc.getLongitude(),
                acc,
                brg,
                spd
        );
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void pushStatusToJs(final String code, final String message) {
        if (!pageReady || webView == null) return;
        final String safeMsg = escapeJs(message);
        final String js = "window.onNativeGpsStatus && window.onNativeGpsStatus('" + escapeJs(code) + "', '" + safeMsg + "');";
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private String escapeJs(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ");
    }

    // =========================================================================
    // NATIVE OFFLINE CAMERA + WATERMARK STAMP + GALLERY SAVE + 1-TAP SHARE
    // =========================================================================

    private long getReliableTimestampMs() {
        long nowElapsed = SystemClock.elapsedRealtime();
        // Use GPS satellite atomic clock if we received a GPS fix in the last 30 minutes
        if (lastGpsUtcTimeMs > 0L && (nowElapsed - lastGpsFixElapsedMs) < 1_800_000L) {
            return lastGpsUtcTimeMs + (nowElapsed - lastGpsFixElapsedMs);
        }
        return System.currentTimeMillis();
    }

    private void launchNativeCamera(boolean skipStoragePrompt) {
        try {
            // On Android 7-9, request WRITE_EXTERNAL_STORAGE once so photos land in public Gallery
            if (!skipStoragePrompt && Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
                if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
                    return;
                }
            }

            tempCaptureFile = new File(getCacheDir(), "kee_capture_" + System.currentTimeMillis() + ".jpg");
            Uri photoUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", tempCaptureFile);

            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            intent.setClipData(ClipData.newRawUri("", photoUri));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);

            if (intent.resolveActivity(getPackageManager()) != null) {
                startActivityForResult(intent, REQ_CAMERA);
            } else {
                notifyPhotoError("No camera app found on this phone.");
            }
        } catch (Exception e) {
            notifyPhotoError("Could not open camera: " + e.getMessage());
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_CAMERA) {
            if (resultCode == RESULT_OK && tempCaptureFile != null && tempCaptureFile.exists() && tempCaptureFile.length() > 1000) {
                final File captured = tempCaptureFile;
                final String stampText = pendingStampText;
                final String codeBadge = pendingCodeBadge;
                final String accentHex = pendingAccentHex;
                final long timestampMs = getReliableTimestampMs();

                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        processAndSaveStampedPhoto(captured, stampText, codeBadge, accentHex, timestampMs);
                    }
                }).start();
            } else {
                if (tempCaptureFile != null && tempCaptureFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempCaptureFile.delete();
                }
            }
        }
    }

    private void processAndSaveStampedPhoto(File srcFile, String stampText, String codeBadge, String accentHex, long timestampMs) {
        Bitmap decoded = null;
        Bitmap oriented = null;
        Bitmap stamped = null;
        try {
            // 1. Read dimensions & compute safe inSampleSize (cap ~2048px for 2GB RAM safety + full WhatsApp sharpness)
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(srcFile.getAbsolutePath(), opts);

            int maxDim = 2048;
            int sample = 1;
            int longest = Math.max(opts.outWidth, opts.outHeight);
            while (longest / (sample * 2) >= maxDim) {
                sample *= 2;
            }
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = sample;
            opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            decoded = BitmapFactory.decodeFile(srcFile.getAbsolutePath(), opts);
            if (decoded == null) {
                notifyPhotoError("Could not read captured photo.");
                return;
            }

            // 2. Apply exact EXIF orientation so photo is never rotated sideways
            int rotDeg = 0;
            try {
                ExifInterface exif = new ExifInterface(srcFile.getAbsolutePath());
                int ori = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                if (ori == ExifInterface.ORIENTATION_ROTATE_90) rotDeg = 90;
                else if (ori == ExifInterface.ORIENTATION_ROTATE_180) rotDeg = 180;
                else if (ori == ExifInterface.ORIENTATION_ROTATE_270) rotDeg = 270;
            } catch (Exception ignored) {}

            int w = decoded.getWidth();
            int h = decoded.getHeight();
            float scale = 1.0f;
            if (Math.max(w, h) > maxDim) {
                scale = (float) maxDim / (float) Math.max(w, h);
            }

            if (rotDeg != 0 || scale < 0.99f) {
                Matrix m = new Matrix();
                if (scale < 0.99f) m.postScale(scale, scale);
                if (rotDeg != 0) m.postRotate(rotDeg);
                oriented = Bitmap.createBitmap(decoded, 0, 0, w, h, m, true);
                if (oriented != decoded) {
                    decoded.recycle();
                    decoded = null;
                }
            } else {
                oriented = decoded;
                decoded = null;
            }

            // 3. Burn clean Date + Time + Chainage stamp onto bottom card (NO coordinates)
            stamped = oriented.copy(Bitmap.Config.ARGB_8888, true);
            oriented.recycle();
            oriented = null;

            drawWatermarkOnBitmap(stamped, stampText, codeBadge, accentHex, timestampMs);

            // 4. Save at 92% JPEG quality into Pictures/KEE Chainage/
            String safeTag = stampText.replaceAll("[^A-Za-z0-9+_-]+", "_");
            String fileStamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date(timestampMs));
            String fileName = "KEE_" + safeTag + "_" + fileStamp + ".jpg";

            Uri savedUri = saveBitmapToGallery(stamped, fileName);
            if (savedUri == null) {
                notifyPhotoError("Could not save photo to Gallery.");
                return;
            }

            lastSavedPhotoUri = savedUri;
            notifyPhotoSaved(stampText, fileName);
        } catch (Throwable t) {
            notifyPhotoError("Photo error: " + t.getMessage());
        } finally {
            if (decoded != null && !decoded.isRecycled()) decoded.recycle();
            if (oriented != null && !oriented.isRecycled()) oriented.recycle();
            if (stamped != null && !stamped.isRecycled()) stamped.recycle();
            if (srcFile != null && srcFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                srcFile.delete();
            }
        }
    }

    private void drawWatermarkOnBitmap(Bitmap bmp, String chainageLine, String codeBadge, String accentHex, long timestampMs) {
        // Option 4: Subtle Bottom Edge Strip (~4% visual footprint, zero box/border, chainage + date/time only)
        int w = bmp.getWidth();
        int h = bmp.getHeight();
        int minSide = Math.min(w, h);
        Canvas canvas = new Canvas(bmp);

        int accentColor = Color.parseColor("#F59E0B");
        try {
            if (accentHex != null && accentHex.startsWith("#")) {
                accentColor = Color.parseColor(accentHex);
            }
        } catch (Exception ignored) {}

        // 1. Soft bottom-edge feather gradient (transparent -> 62% black)
        float gradH = Math.max(58f, minSide * 0.085f);
        Paint gradPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        gradPaint.setShader(new LinearGradient(
                0f, h - gradH, 0f, h,
                Color.argb(0, 0, 0, 0),
                Color.argb(158, 0, 0, 0),
                Shader.TileMode.CLAMP
        ));
        canvas.drawRect(0f, h - gradH, w, h, gradPaint);

        // 2. Compute responsive single-line typography (auto-scales if portrait photo is narrow)
        float padX = Math.max(20f, w * 0.028f);
        float padBottom = Math.max(16f, minSide * 0.022f);
        float chSize = Math.max(22f, minSide * 0.032f);
        float dtSize = Math.max(18f, minSide * 0.025f);
        float dotR = Math.max(5f, chSize * 0.24f);
        float dotGap = dotR * 1.8f;

        String leftText = (chainageLine != null && !chainageLine.isEmpty()) ? chainageLine : "Km0+000";
        String dateTime = new SimpleDateFormat("dd MMM yyyy  hh:mm a", Locale.US).format(new Date(timestampMs));

        Paint chPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        chPaint.setColor(Color.WHITE);
        chPaint.setTypeface(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD));
        chPaint.setTextSize(chSize);
        chPaint.setShadowLayer(Math.max(3f, chSize * 0.14f), 0f, Math.max(1.5f, chSize * 0.06f), Color.argb(215, 0, 0, 0));

        Paint dtPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        dtPaint.setColor(Color.argb(235, 241, 245, 249));
        dtPaint.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
        dtPaint.setTextSize(dtSize);
        dtPaint.setTextAlign(Paint.Align.RIGHT);
        dtPaint.setShadowLayer(Math.max(2.5f, dtSize * 0.14f), 0f, Math.max(1.2f, dtSize * 0.06f), Color.argb(215, 0, 0, 0));

        float gapBetween = Math.max(20f, w * 0.03f);
        float totalNeeded = (dotR * 2f + dotGap) + chPaint.measureText(leftText) + gapBetween + dtPaint.measureText(dateTime);
        float availW = w - padX * 2f;
        if (totalNeeded > availW && availW > 80f) {
            float shrink = availW / totalNeeded;
            chSize *= shrink;
            dtSize *= shrink;
            dotR *= shrink;
            dotGap *= shrink;
            chPaint.setTextSize(chSize);
            dtPaint.setTextSize(dtSize);
        }

        // Align baseline cleanly along the bottom edge
        Paint.FontMetrics chFm = chPaint.getFontMetrics();
        float baselineY = h - padBottom - chFm.descent;
        float visualCenterY = baselineY + (chFm.ascent + chFm.descent) * 0.5f;

        // 3. Left side: subtle road-color dot + crisp chainage
        float dotCx = padX + dotR;
        Paint dotFill = new Paint(Paint.ANTI_ALIAS_FLAG);
        dotFill.setColor(accentColor);
        dotFill.setStyle(Paint.Style.FILL);
        canvas.drawCircle(dotCx, visualCenterY, dotR, dotFill);

        Paint dotRing = new Paint(Paint.ANTI_ALIAS_FLAG);
        dotRing.setColor(Color.argb(220, 255, 255, 255));
        dotRing.setStyle(Paint.Style.STROKE);
        dotRing.setStrokeWidth(Math.max(1.4f, dotR * 0.22f));
        canvas.drawCircle(dotCx, visualCenterY, dotR, dotRing);

        canvas.drawText(leftText, dotCx + dotR + dotGap * 0.65f, baselineY, chPaint);

        // 4. Right side: subtle date & time
        canvas.drawText(dateTime, w - padX, baselineY, dtPaint);
    }

    private Uri saveBitmapToGallery(Bitmap bmp, String fileName) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/KEE Chainage");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);

                Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return null;
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) return null;
                    bmp.compress(Bitmap.CompressFormat.JPEG, 92, out);
                }
                values.clear();
                values.put(MediaStore.Images.Media.IS_PENDING, 0);
                resolver.update(uri, values, null, null);
                return uri;
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "KEE Chainage");
                if (!dir.exists() && !dir.mkdirs()) {
                    dir = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
                }
                if (dir == null) return null;
                File outFile = new File(dir, fileName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    bmp.compress(Bitmap.CompressFormat.JPEG, 92, fos);
                }
                MediaScannerConnection.scanFile(this, new String[]{outFile.getAbsolutePath()}, new String[]{"image/jpeg"}, null);
                return FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", outFile);
            }
        } catch (Exception e) {
            return null;
        }
    }

    private void notifyPhotoSaved(final String stampText, final String fileName) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (!pageReady || webView == null) {
                    queuedPhotoSavedStamp = stampText;
                    queuedPhotoSavedFile = fileName;
                    return;
                }
                final String js = "window.onPhotoSaved && window.onPhotoSaved('" + escapeJs(stampText) + "', '" + escapeJs(fileName) + "');";
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void notifyPhotoError(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (!pageReady || webView == null) {
                    queuedPhotoError = msg;
                    return;
                }
                final String js = "window.onPhotoError && window.onPhotoError('" + escapeJs(msg) + "');";
                webView.evaluateJavascript(js, null);
            }
        });
    }

    public class AndroidBridge {
        @JavascriptInterface
        public void copyText(final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) {
                            cm.setPrimaryClip(ClipData.newPlainText("KEE Chainage", text));
                        }
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void capturePhoto(final String stampText, final String codeBadge, final String accentHex) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pendingStampText = (stampText != null && !stampText.isEmpty()) ? stampText : "Km0+000";
                    pendingCodeBadge = codeBadge != null ? codeBadge : "";
                    pendingAccentHex = (accentHex != null && !accentHex.isEmpty()) ? accentHex : "#F59E0B";
                    launchNativeCamera(false);
                }
            });
        }

        @JavascriptInterface
        public void shareLastPhoto() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (lastSavedPhotoUri == null) return;
                    try {
                        Intent share = new Intent(Intent.ACTION_SEND);
                        share.setType(lastSavedMime);
                        share.putExtra(Intent.EXTRA_STREAM, lastSavedPhotoUri);
                        share.setClipData(ClipData.newRawUri("", lastSavedPhotoUri));
                        share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        Intent chooser = Intent.createChooser(share, "Share Site Photo");
                        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivity(chooser);
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void requestGpsPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (!hasLocationPermission()) {
                        requestPermissions(
                                new String[]{
                                        Manifest.permission.ACCESS_FINE_LOCATION,
                                        Manifest.permission.ACCESS_COARSE_LOCATION
                                },
                                REQ_LOCATION
                        );
                    } else {
                        startLocationUpdates();
                    }
                }
            });
        }

        @JavascriptInterface
        public void openLocationSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
                    } catch (Exception ignored) {}
                }
            });
        }
    }
}
