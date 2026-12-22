package com.posechrono.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Xml;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.List;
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
    private static final int THREADS = 12;
    private static final String PROPFIND_BODY =
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop>" +
        "<d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>";

    private final ExecutorService requests = Executors.newFixedThreadPool(THREADS);
    private final ExecutorService jobs = Executors.newSingleThreadExecutor();
    private OkHttpClient client;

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
        ret.put("username", prefs.getString("username", ""));
        call.resolve(ret);
    }

    /** Vérifie la connexion, puis ne l'enregistre que si elle fonctionne. */
    @PluginMethod
    public void connect(PluginCall call) {
        run(call, () -> {
            HttpUrl url = HttpUrl.parse(call.getString("url", ""));
            String username = call.getString("username", "");
            String password = call.getString("password", "");
            if (url == null || username.isEmpty()) throw new NasException("INVALID");
            if (password.isEmpty()) {
                // Champ laissé vide : mot de passe inchangé, si le NAS est le même.
                Connection saved = savedConnection();
                if (!saved.url.host().equals(url.host()) || !saved.username.equals(username)) {
                    throw new NasException("AUTH");
                }
                password = saved.password;
            }
            Connection connection = new Connection(url, username, password);
            listDirectory(connection, "");
            prefs()
                .edit()
                .putString("url", url.toString())
                .putString("username", username)
                .putString("password", encrypt(password))
                .apply();
            return new JSObject();
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        prefs().edit().clear().apply();
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            store.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
            // Clé déjà absente.
        }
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

    /** Lit de petits fichiers texte (fiches JSON d'Eagle), plusieurs à la fois. */
    @PluginMethod
    public void readTexts(PluginCall call) {
        run(call, () -> {
            JSArray paths = call.getArray("paths");
            if (paths == null || paths.length() > MAX_BATCH) throw new NasException("INVALID");
            Connection connection = savedConnection();
            List<Future<String>> pending = new ArrayList<>();
            for (int i = 0; i < paths.length(); i++) {
                String path = paths.getString(i);
                pending.add(requests.submit(() -> readText(connection, path)));
            }
            JSArray texts = new JSArray();
            NasException fatal = null;
            for (Future<String> future : pending) {
                try {
                    texts.put(future.get());
                } catch (java.util.concurrent.ExecutionException e) {
                    NasException error = toNasException(e.getCause());
                    // Fichier absent ou illisible : les autres restent valables.
                    if (!"NOT_FOUND".equals(error.code) && !"SERVER".equals(error.code)) fatal = error;
                    texts.put(org.json.JSONObject.NULL);
                }
            }
            if (fatal != null) throw fatal;
            JSObject ret = new JSObject();
            ret.put("texts", texts);
            return ret;
        });
    }

    private JSArray listDirectory(Connection connection, String path) throws Exception {
        HttpUrl target = connection.resolve(path, true);
        Request request = connection
            .request(target)
            .header("Depth", "1")
            .method("PROPFIND", RequestBody.create(PROPFIND_BODY, MediaType.parse("application/xml; charset=utf-8")))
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
    // Connexion
    // ------------------------------------------------------------------

    private static class Connection {

        final HttpUrl url;
        final String username;
        final String password;

        Connection(HttpUrl url, String username, String password) throws IOException {
            this.url = url;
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
        return new Connection(url, prefs.getString("username", ""), decrypt(password));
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
                String code = toNasException(e).code;
                call.reject(code, code);
            }
        });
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
