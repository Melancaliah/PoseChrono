package com.posechrono.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.media.MediaDataSource;
import android.media.MediaMetadataRetriever;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Xml;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.SSLException;
import okhttp3.Credentials;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.xmlpull.v1.XmlPullParser;

/**
 * Accès en LECTURE SEULE à un NAS par WebDAV.
 *
 * - Seules deux requêtes existent : lister un dossier (PROPFIND) et lire un
 *   fichier (GET). Un test automatique vérifie qu'aucune autre n'est ajoutée.
 * - L'adresse et l'identifiant restent dans les données privées de l'app ; le
 *   mot de passe y est chiffré par une clé du Keystore Android et n'est jamais
 *   renvoyé à la page. Le tout est exclu des sauvegardes Android.
 * - Les messages d'erreur ne contiennent ni adresse ni identifiant.
 */
@CapacitorPlugin(name = "PoseChronoNas")
public class PoseChronoNasPlugin extends Plugin {

    private static final String PREFS = "posechrono_nas";
    private static final String KEY_ALIAS = "posechrono_nas_password";
    private static final int MAX_FILE_BYTES = 16 * 1024 * 1024;
    private static final int MAX_LISTING_BYTES = 96 * 1024 * 1024;
    private static final int MAX_BATCH = 500;
    private static final long MAX_IMAGE_BYTES = 200L * 1024 * 1024;
    /** Images gardées sur l'appareil ; les moins récentes partent en premier. */
    private static final long CACHE_BYTES = 600L * 1024 * 1024;
    static final String MEDIA_PATH = "/_posechrono_nas_";
    private static final int THREADS = 12;
    private static final String PROPFIND_BODY =
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop>" +
        "<d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>";

    private final ExecutorService requests = Executors.newFixedThreadPool(THREADS);
    private final ExecutorService jobs = Executors.newSingleThreadExecutor();
    private OkHttpClient client;
    /** Adresse qui répond sur le réseau actuel (maison ou à distance). */
    private volatile HttpUrl activeUrl;
    private String activeNetwork = "";
    private long lastFailure = 0;
    private final Map<String, Object> downloads = new ConcurrentHashMap<>();

    /** Erreur dont le code est traduit par la page. */
    private static class NasException extends IOException {

        final String code;

        NasException(String code) {
            super(code);
            this.code = code;
        }
    }

    @Override
    public void load() {
        okhttp3.Dispatcher dispatcher = new okhttp3.Dispatcher();
        dispatcher.setMaxRequestsPerHost(THREADS);
        client = new OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            // Une redirection pourrait envoyer le mot de passe ailleurs.
            .followRedirects(false)
            .followSslRedirects(false)
            .addInterceptor(chain -> {
                try {
                    return chain.proceed(chain.request());
                } catch (IOException e) {
                    activeUrl = null; // l'autre adresse sera essayée la prochaine fois
                    throw e;
                }
            })
            .build();
    }

    // ------------------------------------------------------------------
    // Connexion enregistrée
    // ------------------------------------------------------------------

    @PluginMethod
    public void getConnection(PluginCall call) {
        SharedPreferences prefs = prefs();
        JSObject ret = new JSObject();
        ret.put("configured", prefs.contains("url") && prefs.contains("password"));
        ret.put("url", prefs.getString("url", ""));
        ret.put("remoteUrl", prefs.getString("remoteUrl", ""));
        ret.put("username", prefs.getString("username", ""));
        call.resolve(ret);
    }

    /**
     * Vérifie la connexion, puis ne l'enregistre que si elle fonctionne. Avec deux
     * adresses, une seule peut répondre : { unreachable } donne celle qui manque.
     */
    @PluginMethod
    public void connect(PluginCall call) {
        run(call, () -> {
            HttpUrl url = HttpUrl.parse(call.getString("url", ""));
            String remote = call.getString("remoteUrl", "");
            HttpUrl remoteUrl = remote.isEmpty() ? null : HttpUrl.parse(remote);
            if (!remote.isEmpty() && remoteUrl == null) throw new NasException("INVALID");
            String username = call.getString("username", "");
            String password = call.getString("password", "");
            if (url == null || username.isEmpty()) throw new NasException("INVALID");
            if (password.isEmpty()) {
                // Champ laissé vide : mot de passe inchangé, mais jamais envoyé à
                // une adresse pour laquelle il n'a pas été saisi.
                SharedPreferences saved = prefs();
                if (!saved.contains("password")) throw new NasException("PASSWORD");
                boolean known = username.equals(saved.getString("username", ""));
                for (HttpUrl target : new HttpUrl[] { url, remoteUrl }) {
                    known = known && (target == null || isSavedHost(target.host()));
                }
                if (!known) throw new NasException("PASSWORD");
                password = decrypt(saved.getString("password", ""));
            }
            String unreachable = "";
            NasException failure = null;
            int reached = 0;
            for (HttpUrl target : new HttpUrl[] { url, remoteUrl }) {
                if (target == null) continue;
                try {
                    requireSafeNetwork(target);
                    Connection connection = new Connection(target, url, username, password);
                    if (remoteUrl != null && !answers(target)) throw new NasException("UNREACHABLE");
                    listDirectory(connection, "");
                    reached++;
                } catch (Exception e) {
                    failure = toNasException(e);
                    boolean absent = Arrays.asList("UNREACHABLE", "TIMEOUT").contains(failure.code);
                    if (!absent) throw failure;
                    unreachable = target == url ? "local" : "remote";
                }
            }
            if (reached == 0) throw failure;
            prefs()
                .edit()
                .putString("url", url.toString())
                .putString("remoteUrl", remoteUrl == null ? "" : remoteUrl.toString())
                .putString("username", username)
                .putString("password", encrypt(password))
                .apply();
            activeUrl = null;
            lastFailure = 0;
            JSObject ret = new JSObject();
            ret.put("unreachable", unreachable);
            return ret;
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        prefs().edit().clear().apply();
        activeUrl = null;
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            store.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
            // Clé déjà absente.
        }
        File[] files = cacheDirectory().listFiles();
        if (files != null) for (File file : files) file.delete();
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Lecture
    // ------------------------------------------------------------------

    @PluginMethod
    public void list(PluginCall call) {
        run(call, () -> {
            JSArray entries = listDirectory(savedConnection(), call.getString("path", ""));
            JSObject ret = new JSObject();
            ret.put("entries", entries);
            return ret;
        });
    }

    /** Liste plusieurs dossiers à la fois ; null pour un dossier illisible. */
    @PluginMethod
    public void listMany(PluginCall call) {
        run(call, () -> {
            Connection connection = savedConnection();
            JSObject ret = new JSObject();
            ret.put("listings", readMany(call.getArray("paths"), path -> listDirectory(connection, path)));
            return ret;
        });
    }

    /** Vérifie rapidement que le NAS répond (avant ou pendant une session). */
    @PluginMethod
    public void ping(PluginCall call) {
        requests.execute(() -> {
            try {
                Connection connection = savedConnection();
                Request request = connection
                    .request(connection.resolve("", true))
                    .header("Depth", "0")
                    .method("PROPFIND", propfindBody())
                    .build();
                OkHttpClient quick = client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build();
                try (Response response = quick.newCall(request).execute()) {
                    checkStatus(response);
                }
                call.resolve();
            } catch (Exception e) {
                String code = errorCode(e);
                call.reject(code, code);
            }
        });
    }

    /** Lit de petits fichiers texte (fiches JSON d'Eagle), plusieurs à la fois. */
    @PluginMethod
    public void readTexts(PluginCall call) {
        run(call, () -> {
            Connection connection = savedConnection();
            JSObject ret = new JSObject();
            ret.put("texts", readMany(call.getArray("paths"), path -> readText(connection, path)));
            return ret;
        });
    }

    private interface Reader {
        Object read(String path) throws Exception;
    }

    private JSArray readMany(JSArray paths, Reader reader) throws Exception {
        if (paths == null || paths.length() > MAX_BATCH) throw new NasException("INVALID");
        List<Future<Object>> pending = new ArrayList<>();
        for (int i = 0; i < paths.length(); i++) {
            String path = paths.getString(i);
            pending.add(requests.submit(() -> reader.read(path)));
        }
        JSArray results = new JSArray();
        NasException fatal = null;
        for (Future<Object> future : pending) {
            try {
                results.put(future.get());
            } catch (java.util.concurrent.ExecutionException e) {
                NasException error = toNasException(e.getCause());
                // Élément absent ou interdit : les autres restent valables.
                boolean single = Arrays.asList("NOT_FOUND", "SERVER", "FORBIDDEN", "TOO_LARGE").contains(error.code);
                if (!single) fatal = error;
                results.put(org.json.JSONObject.NULL);
            }
        }
        if (fatal != null) throw fatal;
        return results;
    }

    private static RequestBody propfindBody() {
        return RequestBody.create(PROPFIND_BODY, MediaType.parse("application/xml; charset=utf-8"));
    }

    private JSArray listDirectory(Connection connection, String path) throws Exception {
        HttpUrl target = connection.resolve(path, true);
        Request request = connection
            .request(target)
            .header("Depth", "1")
            .method("PROPFIND", propfindBody())
            .build();
        try (Response response = client.newCall(request).execute()) {
            checkStatus(response);
            if (response.code() != 207) throw new NasException("NOT_WEBDAV");
            return parseListing(limited(response.body(), MAX_LISTING_BYTES), target);
        }
    }

    private String readText(Connection connection, String path) throws Exception {
        Request request = connection.request(connection.resolve(path, false)).get().build();
        try (Response response = client.newCall(request).execute()) {
            checkStatus(response);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            try (InputStream in = limited(response.body(), MAX_FILE_BYTES)) {
                int read;
                while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static void checkStatus(Response response) throws NasException {
        int code = response.code();
        if (code >= 200 && code < 300) return;
        if (code == 401) {
            String scheme = String.valueOf(response.header("WWW-Authenticate"));
            throw new NasException(scheme.toLowerCase(java.util.Locale.ROOT).startsWith("digest") ? "DIGEST" : "AUTH");
        }
        if (code == 403) throw new NasException("FORBIDDEN");
        if (code == 404) throw new NasException("NOT_FOUND");
        if (code == 405 || code == 501) throw new NasException("NOT_WEBDAV");
        throw new NasException(code >= 300 && code < 400 ? "NOT_WEBDAV" : "SERVER");
    }

    private static JSArray parseListing(InputStream in, HttpUrl directory) throws Exception {
        XmlPullParser xml = Xml.newPullParser();
        xml.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true);
        xml.setInput(in, null);
        JSArray entries = new JSArray();
        String href = null;
        boolean isDirectory = false;
        long size = 0;
        String base = directory.uri().getPath();
        for (int event = xml.next(); event != XmlPullParser.END_DOCUMENT; event = xml.next()) {
            String tag = xml.getName();
            if (event == XmlPullParser.START_TAG && "DAV:".equals(xml.getNamespace())) {
                if ("response".equals(tag)) {
                    href = null;
                    isDirectory = false;
                    size = 0;
                } else if ("href".equals(tag) && href == null) {
                    href = xml.nextText().trim();
                } else if ("collection".equals(tag)) {
                    isDirectory = true;
                } else if ("getcontentlength".equals(tag)) {
                    try {
                        size = Long.parseLong(xml.nextText().trim());
                    } catch (NumberFormatException ignored) {
                        size = 0;
                    }
                }
            } else if (event == XmlPullParser.END_TAG && "response".equals(tag) && href != null) {
                String name = childName(href, base);
                if (name != null) {
                    JSObject entry = new JSObject();
                    entry.put("name", name);
                    entry.put("directory", isDirectory);
                    entry.put("size", size);
                    entries.put(entry);
                }
            }
        }
        return entries;
    }

    /** Nom d'un enfant direct du dossier listé ; null pour le dossier lui-même. */
    private static String childName(String href, String base) {
        String encoded = Uri.parse(href).getEncodedPath();
        if (encoded == null) return null;
        String path = strip(Uri.decode(encoded));
        String parent = strip(base);
        if (path.equals(parent)) return null;
        String name = path.substring(path.lastIndexOf('/') + 1);
        return name.isEmpty() || name.equals("..") ? null : name;
    }

    private static String strip(String path) {
        int start = 0;
        int end = path.length();
        while (start < end && path.charAt(start) == '/') start++;
        while (end > start && path.charAt(end - 1) == '/') end--;
        return path.substring(start, end);
    }

    private static InputStream limited(ResponseBody body, long max) throws IOException {
        if (body.contentLength() > max) throw new NasException("TOO_LARGE");
        InputStream in = body.byteStream();
        return new java.io.FilterInputStream(in) {
            private long total = 0;

            private int count(int read) throws IOException {
                if (read > 0) total += read;
                if (total > max) throw new NasException("TOO_LARGE");
                return read;
            }

            @Override
            public int read() throws IOException {
                int value = super.read();
                if (value >= 0) count(1);
                return value;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                return count(super.read(b, off, len));
            }
        };
    }

    // ------------------------------------------------------------------
    // Images et vidéos affichées par la page :
    // http://localhost/_posechrono_nas_?path=...&v=...&size=512
    // ------------------------------------------------------------------

    /** Appelé par PoseChronoMediaPlugin, hors du fil principal. */
    WebResourceResponse serve(WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getQueryParameter("path");
        String size = url.getQueryParameter("size");
        if (path == null) return failure();
        String extension = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        try {
            Connection connection = savedConnection();
            if (Arrays.asList("mp4", "webm", "mov").contains(extension)) {
                return size == null
                    ? streamVideo(connection, path, extension, request)
                    : jpeg(videoFrame(connection, path, side(size)), 80);
            }
            File file = cachedImage(connection, path, url.getQueryParameter("v"));
            boolean convert = extension.equals("heic") || extension.equals("heif");
            if (size == null && !convert) {
                return success(mimeOf(extension), new FileInputStream(file));
            }
            return jpeg(
                PoseChronoMediaPlugin.decodeFile(file, size == null ? PoseChronoMediaPlugin.MAX_IMAGE_SIDE : side(size)),
                size == null ? 92 : 80
            );
        } catch (Exception | OutOfMemoryError e) {
            return failure();
        }
    }

    private static int side(String size) {
        return Math.max(64, Math.min(PoseChronoMediaPlugin.MAX_IMAGE_SIDE, Integer.parseInt(size)));
    }

    private static String mimeOf(String extension) {
        switch (extension) {
            case "png":
                return "image/png";
            case "gif":
                return "image/gif";
            case "webp":
                return "image/webp";
            case "webm":
                return "video/webm";
            case "mov":
            case "mp4":
                return "video/mp4";
            default:
                return "image/jpeg";
        }
    }

    private static WebResourceResponse success(String mime, InputStream data) {
        Map<String, String> headers = Collections.singletonMap("Cache-Control", "private, max-age=86400");
        return new WebResourceResponse(mime, null, 200, "OK", headers, data);
    }

    private static WebResourceResponse failure() {
        return new WebResourceResponse(
            "text/plain",
            "utf-8",
            404,
            "Not Found",
            Collections.singletonMap("Cache-Control", "no-store"),
            new ByteArrayInputStream(new byte[0])
        );
    }

    private static WebResourceResponse jpeg(Bitmap bitmap, int quality) {
        if (bitmap == null) return failure();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out);
        bitmap.recycle();
        return success("image/jpeg", new ByteArrayInputStream(out.toByteArray()));
    }

    /** GET dont l'appelant ferme la réponse. */
    private Response open(Connection connection, String path, String range) throws Exception {
        Request.Builder builder = connection.request(connection.resolve(path, false)).get();
        if (range != null) builder.header("Range", range);
        Response response = client.newCall(builder.build()).execute();
        try {
            checkStatus(response);
            return response;
        } catch (NasException e) {
            response.close();
            throw e;
        }
    }

    /**
     * Dans une bibliothèque Eagle, le nom du fichier vient de la fiche. S'il
     * diffère (caractère interdit remplacé...), on cherche dans son dossier.
     */
    private String actualPath(Connection connection, String path) throws Exception {
        int slash = path.lastIndexOf('/');
        if (slash < 0 || !path.substring(0, slash).endsWith(".info")) throw new NasException("NOT_FOUND");
        String directory = path.substring(0, slash);
        String extension = path.substring(path.lastIndexOf('.')).toLowerCase(Locale.ROOT);
        JSArray entries = listDirectory(connection, directory);
        for (int i = 0; i < entries.length(); i++) {
            String name = entries.getJSONObject(i).getString("name");
            boolean thumbnail = name.endsWith("_thumbnail.png");
            if (!thumbnail && name.toLowerCase(Locale.ROOT).endsWith(extension)) return directory + "/" + name;
        }
        throw new NasException("NOT_FOUND");
    }

    private Response openMedia(Connection connection, String path, String range) throws Exception {
        try {
            return open(connection, path, range);
        } catch (NasException e) {
            if (!"NOT_FOUND".equals(e.code)) throw e;
            return open(connection, actualPath(connection, path), range);
        }
    }

    private File cacheDirectory() {
        return new File(getContext().getCacheDir(), "nas");
    }

    private File cachedImage(Connection connection, String path, String version) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(
            (connection.id + "|" + path + "|" + version).getBytes(StandardCharsets.UTF_8)
        );
        StringBuilder key = new StringBuilder();
        for (byte b : digest) key.append(String.format(Locale.ROOT, "%02x", b));
        File file = new File(cacheDirectory(), key.toString());
        // La même image peut être demandée deux fois (préchargement, vignette).
        synchronized (downloads.computeIfAbsent(file.getName(), k -> new Object())) {
            try {
                if (file.exists()) {
                    file.setLastModified(System.currentTimeMillis());
                    return file;
                }
                File directory = cacheDirectory();
                if (!directory.isDirectory() && !directory.mkdirs()) throw new NasException("SERVER");
                File partial = new File(directory, key + ".part");
                try (
                    Response response = openMedia(connection, path, null);
                    InputStream in = limited(response.body(), MAX_IMAGE_BYTES);
                    OutputStream out = new FileOutputStream(partial)
                ) {
                    byte[] buffer = new byte[65536];
                    int read;
                    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                } catch (Exception e) {
                    partial.delete();
                    throw e;
                }
                if (!partial.renameTo(file)) throw new NasException("SERVER");
                trimCache(file);
                return file;
            } finally {
                downloads.remove(file.getName());
            }
        }
    }

    private synchronized void trimCache(File keep) {
        File[] files = cacheDirectory().listFiles();
        if (files == null) return;
        long total = 0;
        for (File file : files) total += file.length();
        if (total <= CACHE_BYTES) return;
        Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (File file : files) {
            if (total <= CACHE_BYTES * 8 / 10) return;
            if (file.equals(keep) || file.getName().endsWith(".part")) continue;
            long length = file.length();
            if (file.delete()) total -= length;
        }
    }

    /** Vidéo lue au fil de l'eau, avec les requêtes partielles du lecteur. */
    private WebResourceResponse streamVideo(
        Connection connection,
        String path,
        String extension,
        WebResourceRequest request
    ) throws Exception {
        String range = null;
        for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
            if ("range".equalsIgnoreCase(header.getKey())) range = header.getValue();
        }
        Response response = openMedia(connection, path, range);
        Map<String, String> headers = new HashMap<>();
        headers.put("Accept-Ranges", "bytes");
        for (String name : new String[] { "Content-Range", "Content-Length" }) {
            String value = response.header(name);
            if (value != null) headers.put(name, value);
        }
        boolean partial = response.code() == 206;
        return new WebResourceResponse(
            mimeOf(extension),
            null,
            partial ? 206 : 200,
            partial ? "Partial Content" : "OK",
            headers,
            response.body().byteStream()
        );
    }

    /** Vidéo du NAS lue par morceaux, juste assez pour en tirer une image. */
    private class RemoteVideo extends MediaDataSource {

        private static final int CHUNK = 512 * 1024;
        private final Connection connection;
        private final String path;
        private long size = -1;
        private long chunkStart = 0;
        private byte[] chunk = new byte[0];

        RemoteVideo(Connection connection, String path) throws IOException {
            this.connection = connection;
            this.path = path;
            load(0);
        }

        private void load(long start) throws IOException {
            String range = "bytes=" + start + "-" + (start + CHUNK - 1);
            try (Response response = openMedia(connection, path, range)) {
                String total = response.header("Content-Range");
                // Sans lecture partielle, il faudrait télécharger toute la vidéo.
                if (response.code() != 206 || total == null) throw new IOException("RANGE");
                size = Long.parseLong(total.substring(total.lastIndexOf("/") + 1).trim());
                chunk = response.body().bytes();
                chunkStart = start;
            } catch (IOException e) {
                throw e;
            } catch (Exception e) {
                throw new IOException(e);
            }
        }

        @Override
        public synchronized int readAt(long position, byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (position >= size) return -1;
            if (position < chunkStart || position >= chunkStart + chunk.length) load(position);
            int from = (int) (position - chunkStart);
            int count = Math.min(length, chunk.length - from);
            if (count <= 0) return -1;
            System.arraycopy(chunk, from, buffer, offset, count);
            return count;
        }

        @Override
        public long getSize() {
            return size;
        }

        @Override
        public void close() {
            chunk = new byte[0];
        }
    }

    private Bitmap videoFrame(Connection connection, String path, int maxSide) throws Exception {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try (RemoteVideo video = new RemoteVideo(connection, path)) {
            retriever.setDataSource(video);
            return PoseChronoMediaPlugin.scaled(retriever.getFrameAtTime(), maxSide);
        } finally {
            retriever.release();
        }
    }

    // ------------------------------------------------------------------
    // Connexion
    // ------------------------------------------------------------------

    private static class Connection {

        final HttpUrl url;
        /** Adresse principale : le cache d'images est commun aux deux adresses. */
        final HttpUrl id;
        final String username;
        final String password;

        Connection(HttpUrl url, HttpUrl id, String username, String password) throws IOException {
            this.url = url;
            this.id = id;
            this.username = username;
            this.password = password;
            // Sans chiffrement, le mot de passe ne doit pas sortir du réseau
            // privé (maison ou VPN de type Tailscale / WireGuard).
            if (!url.isHttps() && !isPrivateHost(url.host())) throw new NasException("INSECURE");
        }

        Request.Builder request(HttpUrl target) {
            return new Request.Builder()
                .url(target)
                .header("Authorization", Credentials.basic(username, password, StandardCharsets.UTF_8));
        }

        HttpUrl resolve(String path, boolean directory) throws NasException {
            HttpUrl.Builder builder = url.newBuilder();
            for (String segment : String.valueOf(path).split("/")) {
                if (segment.isEmpty()) continue;
                if (segment.equals(".") || segment.equals("..")) throw new NasException("INVALID");
                builder.addPathSegment(segment);
            }
            HttpUrl result = builder.build();
            if (directory && !result.encodedPath().endsWith("/")) {
                result = result.newBuilder().addPathSegment("").build();
            }
            return result;
        }
    }

    private static boolean isPrivateHost(String host) throws UnknownHostException {
        for (InetAddress address : InetAddress.getAllByName(host)) {
            byte[] b = address.getAddress();
            boolean carrierGrade = b.length == 4 && (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64; // Tailscale
            boolean uniqueLocal = b.length == 16 && (b[0] & 0xfe) == 0xfc;
            if (
                !address.isSiteLocalAddress() &&
                !address.isLoopbackAddress() &&
                !address.isLinkLocalAddress() &&
                !carrierGrade &&
                !uniqueLocal
            ) {
                return false;
            }
        }
        return true;
    }

    private Connection savedConnection() throws Exception {
        SharedPreferences prefs = prefs();
        HttpUrl url = HttpUrl.parse(prefs.getString("url", ""));
        String password = prefs.getString("password", null);
        if (url == null || password == null) throw new NasException("NOT_CONFIGURED");
        HttpUrl remote = HttpUrl.parse(prefs.getString("remoteUrl", ""));
        return new Connection(chooseUrl(url, remote), url, prefs.getString("username", ""), decrypt(password));
    }

    private boolean isSavedHost(String host) {
        for (String key : new String[] { "url", "remoteUrl" }) {
            HttpUrl saved = HttpUrl.parse(prefs().getString(key, ""));
            if (saved != null && saved.host().equals(host)) return true;
        }
        return false;
    }

    // ------------------------------------------------------------------
    // Choix de l'adresse
    // ------------------------------------------------------------------

    private NetworkCapabilities currentNetwork() {
        ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        Network network = manager.getActiveNetwork();
        return network == null ? null : manager.getNetworkCapabilities(network);
    }

    private boolean onNetwork(int transport) {
        NetworkCapabilities network = currentNetwork();
        return network != null && network.hasTransport(transport);
    }

    /**
     * En 4G/5G sans VPN, une adresse privée désigne un appareil inconnu de
     * l'opérateur : le mot de passe ne doit pas y être envoyé en clair.
     */
    private void requireSafeNetwork(HttpUrl url) throws IOException {
        if (url.isHttps() || "127.0.0.1".equals(url.host())) return;
        boolean cellular = onNetwork(NetworkCapabilities.TRANSPORT_CELLULAR);
        if (cellular && !onNetwork(NetworkCapabilities.TRANSPORT_VPN)) throw new NasException("UNREACHABLE");
    }

    /** Simple ouverture de connexion : aucun identifiant n'est envoyé. */
    private boolean answers(HttpUrl url) {
        try (Socket socket = new Socket()) {
            requireSafeNetwork(url);
            socket.connect(new InetSocketAddress(url.host(), url.port()), 3000);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private synchronized HttpUrl chooseUrl(HttpUrl local, HttpUrl remote) throws IOException {
        ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        String network = String.valueOf(manager.getActiveNetwork());
        if (!network.equals(activeNetwork)) {
            activeNetwork = network;
            activeUrl = null;
            lastFailure = 0;
            client.connectionPool().evictAll();
        }
        HttpUrl current = activeUrl;
        if (current != null) return current;
        // Plusieurs images attendent parfois la même réponse.
        if (System.currentTimeMillis() - lastFailure < 2000) throw new NasException("UNREACHABLE");
        boolean vpn = onNetwork(NetworkCapabilities.TRANSPORT_VPN);
        HttpUrl first = vpn ? remote : local;
        HttpUrl second = vpn ? local : remote;
        for (HttpUrl url : new HttpUrl[] { first, second }) {
            if (url != null && answers(url)) {
                activeUrl = url;
                return url;
            }
        }
        lastFailure = System.currentTimeMillis();
        throw new NasException("UNREACHABLE");
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey secretKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey key = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (key != null) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(
            new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        );
        return generator.generateKey();
    }

    private static String encrypt(String text) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secretKey());
        return (
            Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) +
            ":" +
            Base64.encodeToString(cipher.doFinal(text.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP)
        );
    }

    private static String decrypt(String stored) throws NasException {
        try {
            String[] parts = stored.split(":", 2);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(
                Cipher.DECRYPT_MODE,
                secretKey(),
                new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP))
            );
            return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) {
            // Clé perdue (restauration sur un autre appareil...) : à ressaisir.
            throw new NasException("NOT_CONFIGURED");
        }
    }

    // ------------------------------------------------------------------
    // Exécution et erreurs
    // ------------------------------------------------------------------

    private interface Job {
        JSObject run() throws Exception;
    }

    private void run(PluginCall call, Job job) {
        jobs.execute(() -> {
            try {
                call.resolve(job.run());
            } catch (Exception e) {
                String code = "connect".equals(call.getMethodName()) ? toNasException(e).code : errorCode(e);
                call.reject(code, code);
            }
        });
    }

    private String errorCode(Exception error) {
        String code = toNasException(error).code;
        boolean absent = Arrays.asList("UNREACHABLE", "TIMEOUT").contains(code);
        SharedPreferences prefs = prefs();
        // Hors de la maison sans adresse à distance : le dire clairement.
        boolean localOnly = prefs.contains("url") && prefs.getString("remoteUrl", "").isEmpty();
        return absent && localOnly && onNetwork(NetworkCapabilities.TRANSPORT_CELLULAR) ? "NO_REMOTE" : code;
    }

    private static NasException toNasException(Throwable error) {
        if (error instanceof NasException) return (NasException) error;
        if (error instanceof SocketTimeoutException) return new NasException("TIMEOUT");
        if (error instanceof SSLException) return new NasException("CERTIFICATE");
        if (error instanceof UnknownHostException || error instanceof ConnectException) {
            return new NasException("UNREACHABLE");
        }
        return new NasException(error instanceof IOException ? "UNREACHABLE" : "SERVER");
    }

    @Override
    protected void handleOnDestroy() {
        requests.shutdownNow();
        jobs.shutdownNow();
        super.handleOnDestroy();
    }
}
