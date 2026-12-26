package com.felippedouglas.muux.login;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;

import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.Map;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Reprodução em segundo plano / tela desligada: serviço em primeiro
 * plano (mediaPlayback) mantém o processo vivo fora do app, e a
 * MediaSession + notificação de mídia mostram a música no
 * visualizador do aparelho com play/pausa, anterior e próxima.
 * Quem toca continua sendo o <audio> da interface; os controles
 * daqui voltam para ela pelo plugin (evento "mediaAction").
 */
public class MuuxMediaService extends Service {

    static final String ACTION_UPDATE = "com.felippedouglas.muux.MEDIA_UPDATE";
    static final String ACTION_PLAY = "com.felippedouglas.muux.MEDIA_PLAY";
    static final String ACTION_PAUSE = "com.felippedouglas.muux.MEDIA_PAUSE";
    static final String ACTION_NEXT = "com.felippedouglas.muux.MEDIA_NEXT";
    static final String ACTION_PREV = "com.felippedouglas.muux.MEDIA_PREV";
    private static final String CHANNEL = "muux-playback";
    private static final int NOTIF_ID = 7711;

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private String title = "";
    private String artist = "";
    private String album = "";
    private String artworkUrl = "";
    private Bitmap artwork;
    // Cache de capas já baixadas (melhoria nº 7): voltar a uma
    // música ou trocar para a próxima pré-carregada mostra a capa
    // na hora, sem baixar de novo. Teto de 24 capas.
    private final Map<String, Bitmap> artworkCache =
            new LinkedHashMap<String, Bitmap>(32, 0.75f, true) {
                @Override protected boolean removeEldestEntry(
                        Map.Entry<String, Bitmap> eldest) {
                    return size() > 24;
                }
            };
    private boolean playing;
    private long positionMs;
    private long durationMs;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL, "Reprodução", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
        session = new MediaSession(this, "Muux");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { dispatch("play", -1); }
            @Override public void onPause() { dispatch("pause", -1); }
            @Override public void onSkipToNext() { dispatch("next", -1); }
            @Override public void onSkipToPrevious() { dispatch("prev", -1); }
            @Override public void onSeekTo(long pos) { dispatch("seek", pos / 1000.0); }
            @Override public void onStop() { dispatch("pause", -1); }
        });
        session.setActive(true);
        PowerManager pm = getSystemService(PowerManager.class);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Muux:playback");
            wakeLock.setReferenceCounted(false);
        }
        audioManager = getSystemService(AudioManager.class);
    }

    private void dispatch(String action, double positionSeconds) {
        MuuxLoginPlugin.dispatchMediaAction(action, positionSeconds);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_PLAY.equals(action)) dispatch("play", -1);
        else if (ACTION_PAUSE.equals(action)) dispatch("pause", -1);
        else if (ACTION_NEXT.equals(action)) dispatch("next", -1);
        else if (ACTION_PREV.equals(action)) dispatch("prev", -1);
        else if (intent != null) {
            title = intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "";
            artist = intent.getStringExtra("artist") != null ? intent.getStringExtra("artist") : "";
            album = intent.getStringExtra("album") != null ? intent.getStringExtra("album") : "";
            String art = intent.getStringExtra("artwork") != null ? intent.getStringExtra("artwork") : "";
            playing = intent.getBooleanExtra("playing", false);
            positionMs = (long) (intent.getDoubleExtra("position", 0) * 1000);
            durationMs = (long) (intent.getDoubleExtra("duration", 0) * 1000);
            if (title.isEmpty()) { stopSelf(); return START_NOT_STICKY; }
            if (!art.equals(artworkUrl)) {
                artworkUrl = art;
                Bitmap cached = artworkCache.get(art);
                artwork = cached;
                if (cached == null) fetchArtwork(art, true);
            }
            // Pré-carrega a capa da próxima faixa da fila.
            String nextArt = intent.getStringExtra("nextArtwork");
            if (nextArt != null && !nextArt.isEmpty()
                    && !artworkCache.containsKey(nextArt)) {
                fetchArtwork(nextArt, false);
            }
        }
        if (title.isEmpty()) { stopSelf(); return START_NOT_STICKY; }
        updateSession();
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIF_ID, notification);
        }
        if (playing) {
            requestFocus();
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
        } else if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        return START_STICKY;
    }

    private void requestFocus() {
        if (audioManager == null) return;
        AudioManager.OnAudioFocusChangeListener listener = change -> {
            if (change == AudioManager.AUDIOFOCUS_LOSS
                    || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                dispatch("pause", -1);
            }
        };
        if (Build.VERSION.SDK_INT >= 26) {
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build())
                    .setOnAudioFocusChangeListener(listener)
                    .build();
            audioManager.requestAudioFocus(focusRequest);
        } else {
            audioManager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN);
        }
    }

    private void fetchArtwork(String url, boolean current) {
        if (url == null || url.isEmpty()) return;
        new Thread(() -> {
            // Uma nova tentativa em caso de falha: antes, um erro
            // de rede deixava a notificação sem capa até trocar de
            // música (melhoria nº 7).
            for (int attempt = 0; attempt < 2; attempt++) {
                try {
                    HttpURLConnection conn =
                            (HttpURLConnection) new URL(url).openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(8000);
                    try (InputStream in = conn.getInputStream()) {
                        Bitmap bmp = BitmapFactory.decodeStream(in);
                        if (bmp != null) {
                            artworkCache.put(url, bmp);
                            if (current && url.equals(artworkUrl)) {
                                artwork = bmp;
                                updateSession();
                                NotificationManager nm =
                                        getSystemService(NotificationManager.class);
                                if (nm != null && !title.isEmpty()) {
                                    nm.notify(NOTIF_ID, buildNotification());
                                }
                            }
                            return;
                        }
                    }
                } catch (Exception ignored) { /* tenta de novo abaixo */ }
                try { Thread.sleep(1200); } catch (InterruptedException e) { return; }
            }
        }).start();
    }

    private void updateSession() {
        if (session == null) return;
        MediaMetadata.Builder meta = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        if (artwork != null) meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, artwork);
        session.setMetadata(meta.build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT
                | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO
                | PlaybackState.ACTION_STOP;
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(actions)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        positionMs, playing ? 1f : 0f, SystemClock.elapsedRealtime())
                .build());
    }

    private PendingIntent actionIntent(String action, int code) {
        Intent intent = new Intent(this, MuuxMediaService.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getService(this, code, intent, flags);
    }

    private Notification buildNotification() {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent content = open != null
                ? PendingIntent.getActivity(this, 0, open, flags) : null;
        int smallIcon = getApplicationInfo().icon != 0
                ? getApplicationInfo().icon : android.R.drawable.ic_media_play;
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(smallIcon)
                .setContentTitle(title)
                .setContentText(artist)
                .setSubText(album)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .addAction(android.R.drawable.ic_media_previous, "Anterior",
                        actionIntent(ACTION_PREV, 1))
                .addAction(playing ? android.R.drawable.ic_media_pause
                                : android.R.drawable.ic_media_play,
                        playing ? "Pausar" : "Tocar",
                        actionIntent(playing ? ACTION_PAUSE : ACTION_PLAY, 2))
                .addAction(android.R.drawable.ic_media_next, "Próxima",
                        actionIntent(ACTION_NEXT, 3))
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));
        if (content != null) builder.setContentIntent(content);
        if (artwork != null) builder.setLargeIcon(artwork);
        return builder.build();
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (audioManager != null && focusRequest != null
                && Build.VERSION.SDK_INT >= 26) {
            audioManager.abandonAudioFocusRequest(focusRequest);
        }
        if (session != null) { session.setActive(false); session.release(); }
        super.onDestroy();
    }

    static void update(Context context, String title, String artist, String album,
                       String artwork, String nextArtwork, boolean playing,
                       double position, double duration) {
        Intent intent = new Intent(context, MuuxMediaService.class)
                .setAction(ACTION_UPDATE)
                .putExtra("title", title).putExtra("artist", artist)
                .putExtra("album", album).putExtra("artwork", artwork)
                .putExtra("nextArtwork", nextArtwork)
                .putExtra("playing", playing)
                .putExtra("position", position).putExtra("duration", duration);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, MuuxMediaService.class));
    }
}
