package com.posechrono.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Locale;

/**
 * Plugin natif PoseChrono (Android).
 *
 * - pickFolder / pickFiles : sélecteurs du Storage Access Framework, avec une
 *   permission de lecture PERSISTANTE (l'accès reste mémorisé après un
 *   redémarrage de l'application ou du téléphone) ;
 * - listFolder : liste récursive des images / vidéos d'un dossier choisi ;
 * - /_posechrono_image_ : sert une image réduite (vignettes du bilan) ou
 *   convertie en JPEG (HEIC / HEIF, que la WebView ne sait pas afficher) ;
 * - releaseAccess : rend la permission quand l'utilisateur retire une source ;
 * - setKeepAwake : garde l'écran allumé pendant une session ;
 * - openExternal : ouvre un lien http(s) dans le navigateur du téléphone.
 *
 * Lecture seule : aucune méthode n'écrit, ne déplace ni ne supprime de fichier.
 * Bouton retour, mise en arrière-plan et version de l'app : plugin officiel
 * @capacitor/app.
 *
 * Source de référence : apps/mobile/native/android/ (copiée dans le projet
 * Android par apps/mobile/scripts/setup-android.js).
 */
@CapacitorPlugin(
    name = "PoseChronoMedia",
    permissions = @Permission(
        alias = PoseChronoMediaPlugin.LOCAL_NETWORK,
        strings = { "android.permission.ACCESS_LOCAL_NETWORK" }
    )
)
public class PoseChronoMediaPlugin extends Plugin {

    static final String LOCAL_NETWORK = "localNetwork";
    /** Android 17 : première version qui exige l'autorisation. */
    private static final int LOCAL_NETWORK_SDK = 37;

    /** Garde-fous pour les très gros dossiers. */
    private static final int MAX_FILES = 20000;
    private static final int MAX_DEPTH = 12;

    private static final String[] CHILD_COLUMNS = new String[] {
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_SIZE,
        DocumentsContract.Document.COLUMN_LAST_MODIFIED
    };

    private static final String[] MEDIA_EXTENSIONS = new String[] {
        ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".heic", ".heif",
        ".mp4", ".webm", ".mov", ".m4v"
    };

    // ------------------------------------------------------------------
    // Images réduites ou converties, demandées par la page sous la forme
    // http://localhost/_posechrono_image_?uri=content%3A...&size=512
    // ------------------------------------------------------------------

    private static final String IMAGE_PATH = "/_posechrono_image_";
    static final int MAX_IMAGE_SIDE = 4096;
    private static final int MIN_IMAGE_SIDE = 64;

    @Override
    public void load() {
        getBridge()
            .setWebViewClient(
                new BridgeWebViewClient(getBridge()) {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        Uri url = request.getUrl();
                        if (IMAGE_PATH.equals(url.getPath()) && "localhost".equals(url.getHost())) {
                            return serveImage(url);
                        }
                        if (PoseChronoNasPlugin.MEDIA_PATH.equals(url.getPath()) && "localhost".equals(url.getHost())) {
                            return ((PoseChronoNasPlugin) getBridge().getPlugin("PoseChronoNas").getInstance()).serve(request);
                        }
                        return super.shouldInterceptRequest(view, request);
                    }
                }
            );
    }

    /** Appelé hors du fil principal ; une image à la fois pour limiter la mémoire. */
    private synchronized WebResourceResponse serveImage(Uri requestUrl) {
        try {
            Uri uri = Uri.parse(String.valueOf(requestUrl.getQueryParameter("uri")));
            if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return imageError();
            int side = MAX_IMAGE_SIDE;
            String size = requestUrl.getQueryParameter("size");
            if (size != null) {
                side = Math.max(MIN_IMAGE_SIDE, Math.min(MAX_IMAGE_SIDE, Integer.parseInt(size)));
            }
            Bitmap bitmap = decodeImage(uri, side);
            if (bitmap == null) return imageError();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, size != null ? 80 : 92, out);
            bitmap.recycle();
            return new WebResourceResponse(
                "image/jpeg",
                null,
                200,
                "OK",
                Collections.singletonMap("Cache-Control", "private, max-age=86400"),
                new ByteArrayInputStream(out.toByteArray())
            );
        } catch (Exception | OutOfMemoryError e) {
            return imageError();
        }
    }

    private static WebResourceResponse imageError() {
        return new WebResourceResponse(
            "text/plain",
            "utf-8",
            404,
            "Not Found",
            Collections.<String, String>emptyMap(),
            new ByteArrayInputStream(new byte[0])
        );
    }

    /** Décode l'image (ou une vue de la vidéo), son plus grand côté réduit à maxSide. */
    private Bitmap decodeImage(Uri uri, int maxSide) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        String mime = resolver.getType(uri);
        if (mime != null && mime.startsWith("video/")) return decodeVideoFrame(uri, maxSide);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return decode(ImageDecoder.createSource(resolver, uri), maxSide);
        }

        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        try (InputStream in = resolver.openInputStream(uri)) {
            BitmapFactory.decodeStream(in, null, options);
        }
        int longest = Math.max(options.outWidth, options.outHeight);
        options.inSampleSize = 1;
        while (longest / (options.inSampleSize * 2) >= maxSide) options.inSampleSize *= 2;
        options.inJustDecodeBounds = false;
        try (InputStream in = resolver.openInputStream(uri)) {
            return BitmapFactory.decodeStream(in, null, options);
        }
    }

    private Bitmap decodeVideoFrame(Uri uri, int maxSide) throws IOException {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(getContext(), uri);
            return scaled(retriever.getFrameAtTime(), maxSide);
        } finally {
            retriever.release();
        }
    }

    static Bitmap scaled(Bitmap frame, int maxSide) {
        if (frame == null) return null;
        float scale = Math.min(1f, maxSide / (float) Math.max(frame.getWidth(), frame.getHeight()));
        if (scale >= 1f) return frame;
        return Bitmap.createScaledBitmap(
            frame,
            Math.max(1, Math.round(frame.getWidth() * scale)),
            Math.max(1, Math.round(frame.getHeight() * scale)),
            true
        );
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.P)
    private static Bitmap decode(ImageDecoder.Source source, int maxSide) throws IOException {
        return ImageDecoder.decodeBitmap(source, (decoder, info, src) -> {
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            int width = info.getSize().getWidth();
            int height = info.getSize().getHeight();
            float scale = Math.min(1f, maxSide / (float) Math.max(width, height));
            decoder.setTargetSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        });
    }

    /** Image déjà téléchargée depuis un NAS (voir PoseChronoNasPlugin). */
    static synchronized Bitmap decodeFile(java.io.File file, int maxSide) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return decode(ImageDecoder.createSource(file), maxSide);
        }
        return scaled(BitmapFactory.decodeFile(file.getPath()), maxSide);
    }

    // ------------------------------------------------------------------
    // Choix d'un dossier
    // ------------------------------------------------------------------

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onFolderPicked");
    }

    @ActivityCallback
    private void onFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject canceled = new JSObject();
            canceled.put("canceled", true);
            call.resolve(canceled);
            return;
        }
        Uri treeUri = data.getData();
        boolean persisted = takeReadPermission(treeUri);

        String docId;
        try {
            docId = DocumentsContract.getTreeDocumentId(treeUri);
        } catch (IllegalArgumentException e) {
            call.reject("Invalid folder", "INVALID_FOLDER", e);
            return;
        }
        Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
        String name = queryDisplayName(docUri);
        String displayPath = displayPathFromDocumentId(docId);
        if (name == null || name.isEmpty()) name = lastPathSegment(displayPath);

        JSObject ret = new JSObject();
        ret.put("canceled", false);
        ret.put("uri", treeUri.toString());
        ret.put("name", name);
        ret.put("displayPath", displayPath);
        ret.put("persisted", persisted);
        call.resolve(ret);
    }

    // ------------------------------------------------------------------
    // Choix de photos / vidéos une à une
    // ------------------------------------------------------------------

    @PluginMethod
    public void pickFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "image/*", "video/*" });
        boolean multiple = Boolean.TRUE.equals(call.getBoolean("multiple", true));
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onFilesPicked");
    }

    @ActivityCallback
    private void onFilesPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        JSObject ret = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            ret.put("canceled", true);
            call.resolve(ret);
            return;
        }
        JSArray files = new JSArray();
        if (data.getClipData() != null) {
            int count = data.getClipData().getItemCount();
            for (int i = 0; i < count; i++) {
                Uri uri = data.getClipData().getItemAt(i).getUri();
                if (uri != null) files.put(describePickedFile(uri));
            }
        } else if (data.getData() != null) {
            files.put(describePickedFile(data.getData()));
        }
        ret.put("canceled", files.length() == 0);
        ret.put("files", files);
        call.resolve(ret);
    }

    private JSObject describePickedFile(Uri uri) {
        boolean persisted = takeReadPermission(uri);
        ContentResolver resolver = getContext().getContentResolver();
        JSObject file = new JSObject();
        file.put("uri", uri.toString());
        String name = queryDisplayName(uri);
        file.put("name", name != null ? name : "image");
        String mime = resolver.getType(uri);
        file.put("mime", mime != null ? mime : "");
        file.put("persisted", persisted);
        return file;
    }

    // ------------------------------------------------------------------
    // Contenu d'un dossier (récursif)
    // ------------------------------------------------------------------

    @PluginMethod
    public void listFolder(PluginCall call) {
        String uriString = call.getString("uri");
        if (uriString == null || uriString.isEmpty()) {
            call.reject("Missing uri", "INVALID_ARGUMENT");
            return;
        }
        boolean recursive = Boolean.TRUE.equals(call.getBoolean("recursive", true));
        Uri treeUri = Uri.parse(uriString);
        ContentResolver resolver = getContext().getContentResolver();

        try {
            String rootId = DocumentsContract.getTreeDocumentId(treeUri);
            JSArray files = new JSArray();
            int fileCount = 0;
            boolean truncated = false;

            // Parcours en largeur : { documentId, cheminRelatif, profondeur }.
            ArrayDeque<Object[]> queue = new ArrayDeque<>();
            queue.add(new Object[] { rootId, "", 0 });

            while (!queue.isEmpty() && !truncated) {
                Object[] current = queue.poll();
                String parentId = (String) current[0];
                String parentPath = (String) current[1];
                int depth = (Integer) current[2];
                Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId);

                try (Cursor cursor = resolver.query(childrenUri, CHILD_COLUMNS, null, null, null)) {
                    if (cursor == null) continue;
                    while (cursor.moveToNext()) {
                        String childId = cursor.getString(0);
                        String name = cursor.getString(1);
                        String mime = cursor.getString(2);
                        if (childId == null || name == null) continue;
                        // Dossiers / fichiers cachés (.thumbnails, .trashed-..., .nomedia).
                        if (name.startsWith(".")) continue;
                        String relativePath = parentPath.isEmpty() ? name : parentPath + "/" + name;

                        if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                            if (recursive && depth < MAX_DEPTH) {
                                queue.add(new Object[] { childId, relativePath, depth + 1 });
                            }
                            continue;
                        }
                        if (!isMedia(name, mime)) continue;

                        JSObject file = new JSObject();
                        file.put("uri", DocumentsContract.buildDocumentUriUsingTree(treeUri, childId).toString());
                        file.put("name", name);
                        file.put("mime", mime != null ? mime : "");
                        file.put("size", cursor.isNull(3) ? 0 : cursor.getLong(3));
                        file.put("lastModified", cursor.isNull(4) ? 0 : cursor.getLong(4));
                        file.put("relativePath", relativePath);
                        files.put(file);
                        fileCount++;
                        if (fileCount >= MAX_FILES) {
                            truncated = true;
                            break;
                        }
                    }
                }
            }

            JSObject ret = new JSObject();
            ret.put("files", files);
            ret.put("truncated", truncated);
            call.resolve(ret);
        } catch (SecurityException e) {
            call.reject("Access to the folder was lost", "ACCESS_DENIED", e);
        } catch (Exception e) {
            call.reject("Unable to read the folder", "LIST_FAILED", e);
        }
    }

    // ------------------------------------------------------------------
    // Permissions
    // ------------------------------------------------------------------

    @PluginMethod
    public void releaseAccess(PluginCall call) {
        String uriString = call.getString("uri");
        if (uriString != null && !uriString.isEmpty()) {
            try {
                getContext()
                    .getContentResolver()
                    .releasePersistableUriPermission(Uri.parse(uriString), Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException ignored) {
                // Pas (ou plus) de permission persistante : rien à rendre.
            }
        }
        call.resolve();
    }

    private boolean takeReadPermission(Uri uri) {
        try {
            getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return true;
        } catch (SecurityException e) {
            // Accès valable pour cette exécution seulement.
            return false;
        }
    }

    // ------------------------------------------------------------------
    // Écran allumé
    // ------------------------------------------------------------------

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity", "NO_ACTIVITY");
            return;
        }
        activity.runOnUiThread(() -> {
            if (enabled) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    // ------------------------------------------------------------------
    // Réseau local (NAS, synchro avec un ordinateur)
    // ------------------------------------------------------------------

    /** { granted }. Avec request = true, affiche la demande d'Android si besoin. */
    @PluginMethod
    public void localNetworkAccess(PluginCall call) {
        boolean ask = Boolean.TRUE.equals(call.getBoolean("request", false));
        if (ask && !hasLocalNetworkAccess()) {
            requestPermissionForAlias(LOCAL_NETWORK, call, "onLocalNetworkAnswer");
            return;
        }
        resolveLocalNetworkAccess(call);
    }

    @PermissionCallback
    private void onLocalNetworkAnswer(PluginCall call) {
        resolveLocalNetworkAccess(call);
    }

    private boolean hasLocalNetworkAccess() {
        return (
            Build.VERSION.SDK_INT < LOCAL_NETWORK_SDK ||
            getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED
        );
    }

    private void resolveLocalNetworkAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasLocalNetworkAccess());
        call.resolve(ret);
    }

    // ------------------------------------------------------------------
    // Liens externes
    // ------------------------------------------------------------------

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url");
        if (url == null) {
            call.reject("Missing url", "INVALID_ARGUMENT");
            return;
        }
        String lower = url.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("https://") && !lower.startsWith("http://")) {
            call.reject("Only http(s) links are allowed", "INVALID_ARGUMENT");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No activity", "NO_ACTIVITY");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No app can open this link", "NO_HANDLER", e);
        }
    }

    // ------------------------------------------------------------------
    // Utilitaires
    // ------------------------------------------------------------------

    private String queryDisplayName(Uri uri) {
        try (
            Cursor cursor = getContext()
                .getContentResolver()
                .query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)
        ) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                return cursor.getString(0);
            }
        } catch (Exception ignored) {
            // Nom indisponible : on retombe sur l'identifiant du document.
        }
        return null;
    }

    /** "primary:Pictures/Refs" -> "Pictures/Refs" (affichage seulement). */
    private static String displayPathFromDocumentId(String documentId) {
        if (documentId == null) return "";
        int colon = documentId.indexOf(':');
        String path = colon >= 0 ? documentId.substring(colon + 1) : documentId;
        return path.isEmpty() ? documentId : path;
    }

    private static String lastPathSegment(String path) {
        if (path == null || path.isEmpty()) return "";
        int slash = path.lastIndexOf('/');
        return slash >= 0 ? path.substring(slash + 1) : path;
    }

    private static boolean isMedia(String name, String mime) {
        if (mime != null && (mime.startsWith("image/") || mime.startsWith("video/"))) return true;
        String lower = name.toLowerCase(Locale.ROOT);
        for (String ext : MEDIA_EXTENSIONS) {
            if (lower.endsWith(ext)) return true;
        }
        return false;
    }
}
