fn main() {
    // Declara os comandos do app para gerar as permissões allow-*
    // usadas em capabilities/default.json. Sem isto, a origem remota
    // http://localhost:47821 (onde o frontend é servido) não consegue
    // invocar nenhum comando via IPC e a API nunca responde.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "innertube",
                "download_audio",
                "import_fetch",
                "discord_connect",
                "discord_activity",
                "discord_disconnect",
                "discord_status",
                "import_login",
                "import_logout",
                "listen_host_start",
                "listen_host_stop",
                "update_check",
                "update_download_install",
                "update_cleanup",
            ]),
        ),
    )
    .unwrap();
}
