//! Discord Rich Presence: shows "Playing <the launcher's Discord application>"
//! with the instance being played on the player's Discord profile.
//!
//! The IPC client is blocking, so it lives on its own thread and is driven by
//! messages. Discord may not be running (or may be restarted), so the thread
//! reconnects quietly every [`RETRY_EVERY`] and never reports errors to the UI.

use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;

use discord_rich_presence::activity::{Activity, Assets, Button, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};

use super::instance::{Instance, LoaderKind};

/// How often a missing Discord connection is retried.
const RETRY_EVERY: Duration = Duration::from_secs(15);
/// Asset key of the logo uploaded under Rich Presence → Art Assets in the
/// Discord application.
const LARGE_IMAGE: &str = "orbit-new";
/// The two buttons under the presence (Discord allows at most two). Only other
/// people see them; Discord hides them on your own profile.
const BUTTONS: [(&str, &str); 2] = [
    ("Join Discord", "https://discord.gg/zGPCUGE2UF"),
    ("Get Orbit Launcher", "https://github.com/MineArcadeStudio/Orbit-Launcher/releases/latest"),
];

/// The launcher's application on the Discord Developer Portal (IDs are
/// public). Build with `ORBIT_LAUNCHER_DISCORD_APP_ID=<id>` (or the old
/// `MINEARCADE_DISCORD_APP_ID`) to swap it; an empty value turns Rich Presence
/// off entirely.
pub fn app_id() -> &'static str {
    option_env!("ORBIT_LAUNCHER_DISCORD_APP_ID")
        .or(option_env!("MINEARCADE_DISCORD_APP_ID"))
        .unwrap_or("1566135647021043893")
}

/// What one running game shows.
#[derive(Debug, Clone)]
pub struct Game {
    pub instance_id: String,
    pub name: String,
    pub game_version: String,
    pub loader: LoaderKind,
    /// Where in the game the player is, read from the game's log as it runs.
    pub place: Place,
    /// Orbit Client says where the player is: then vanilla's log lines are ignored, since a failed
    /// "Connecting to" leaves the player in the menus without vanilla saying so.
    pub orbit_says: bool,
    /// Unix seconds, for Discord's "elapsed" timer.
    pub started: i64,
}

impl Game {
    pub fn from_instance(instance: &Instance) -> Self {
        Self {
            instance_id: instance.id.clone(),
            name: instance.name.clone(),
            game_version: instance.game_version.clone(),
            loader: instance.loader,
            // Not the instance's Quick Play server: the game may never join it, and leaves it again.
            place: Place::Unknown,
            orbit_says: false,
            started: chrono::Utc::now().timestamp(),
        }
    }
}

/// Where a running game is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// Starting up, or no line about it yet.
    Unknown,
    Menus,
    Singleplayer,
    Realms,
    /// A server, by the address the player used (no port); None when it isn't shown, like a bare IP.
    Server(Option<String>),
}

/// What a game log line says about where the player went, and whether Orbit Client said it.
/// Orbit Client logs "[Orbit presence] menus|singleplayer|realms|server <address>" on every change;
/// vanilla logs "Connecting to <host>, <port>" when joining a server, and the integrated server's
/// start and stop for singleplayer, but nothing when leaving a server.
pub fn place_from_log(line: &str) -> Option<(Place, bool)> {
    const ORBIT: &str = "[Orbit presence] ";
    if let Some(at) = line.find(ORBIT) {
        let what = line[at + ORBIT.len()..].trim();
        let place = match what {
            "menus" => Place::Menus,
            "singleplayer" => Place::Singleplayer,
            "realms" => Place::Realms,
            "server" => Place::Server(None),
            other => match other.strip_prefix("server ") {
                Some(address) => Place::Server(shown_address(address)),
                None => return None,
            },
        };
        return Some((place, true));
    }
    const CONNECTING: &str = "]: Connecting to ";
    if let Some(at) = line.find(CONNECTING) {
        let rest = &line[at + CONNECTING.len()..];
        let host = rest.rsplit_once(", ").map_or(rest, |(host, _)| host);
        return Some((Place::Server(shown_address(host)), false));
    }
    if line.contains("]: Starting integrated minecraft server") {
        return Some((Place::Singleplayer, false));
    }
    // "[Server thread/INFO]: Stopping server" in latest.log, "[Server thread/INFO] [MinecraftServer]: ..." here.
    if line.contains("[Server thread/") && line.trim_end().ends_with("]: Stopping server") {
        return Some((Place::Menus, false));
    }
    None
}

/// Well-known public servers: the only ones named on Discord and to friends. Any other server shows as
/// "a server". The same list is in src/js/public-servers.js and Orbit Client's PublicServers: change all three.
pub const PUBLIC_SERVERS: [&str; 26] = [
    "hypixel.net", "minemen.club", "cubecraft.net", "wynncraft.com", "2b2t.org", "mineplex.com", "manacube.com",
    "pika-network.net", "jartexnetwork.com", "blocksmc.com", "minehut.com", "minehut.gg", "mccentral.org",
    "purpleprison.org", "lemoncloud.net", "herobrine.org", "oplegends.com", "extremecraft.net", "earthmc.net",
    "mineclub.com", "hoplite.gg", "universocraft.com", "gommehd.net", "invadedlands.net", "munchymc.com",
    "minearcade.org",
];

/// The address the game connected to, as the log has it ("host:port"), for Ask to join. Some(None)
/// when the player went somewhere that isn't a server (menus, singleplayer, Realms).
pub fn raw_address_from_log(line: &str) -> Option<Option<String>> {
    const ORBIT: &str = "[Orbit presence] ";
    if let Some(at) = line.find(ORBIT) {
        let what = line[at + ORBIT.len()..].trim();
        return Some(what.strip_prefix("server ").map(|a| a.trim().to_string()));
    }
    const CONNECTING: &str = "]: Connecting to ";
    if let Some(at) = line.find(CONNECTING) {
        let rest = line[at + CONNECTING.len()..].trim();
        return Some(Some(match rest.rsplit_once(", ") {
            Some((host, "25565")) => host.to_string(),
            Some((host, port)) => format!("{host}:{port}"),
            None => rest.to_string(),
        }));
    }
    match place_from_log(line) {
        Some((Place::Singleplayer | Place::Menus, _)) => Some(None),
        _ => None,
    }
}

/// The address as shown on a public Discord profile: a well-known public server's domain without its
/// port. Any other (a friend's own server, a bare IP, a LAN name) is left out.
fn shown_address(address: &str) -> Option<String> {
    let address = address.trim().trim_end_matches('.');
    if address.starts_with('[') {
        return None; // [IPv6]:port
    }
    let host = match address.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => host,
        _ => address,
    };
    let host = host.to_ascii_lowercase();
    let is_ip = host.parse::<std::net::IpAddr>().is_ok();
    let is_local = !host.contains('.') || host.ends_with(".local") || host.ends_with(".lan") || host.ends_with(".home");
    let plain = !host.is_empty() && host.len() <= 80 && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    let known = PUBLIC_SERVERS.iter().any(|k| host == *k || host.ends_with(&format!(".{k}")));
    (plain && !is_ip && !is_local && known).then_some(host)
}

enum Message {
    Enabled(bool),
    Started(Game),
    Stopped(String),
    Moved(String, Place, bool),
}

/// Cheap handle to the presence thread; every method is fire-and-forget.
#[derive(Clone)]
pub struct Presence {
    tx: Option<Sender<Message>>,
}

impl Presence {
    /// Start the presence thread (a no-op handle when no app ID is built in).
    pub fn start(enabled: bool) -> Self {
        let id = app_id().trim();
        if id.is_empty() {
            log::info!("Discord Rich Presence is off: no application ID in this build");
            return Self { tx: None };
        }
        let (tx, rx) = mpsc::channel();
        let id = id.to_string();
        let spawned = std::thread::Builder::new()
            .name("discord-presence".into())
            .spawn(move || run(&id, enabled, rx));
        match spawned {
            Ok(_) => Self { tx: Some(tx) },
            Err(error) => {
                log::warn!("couldn't start Discord Rich Presence: {error}");
                Self { tx: None }
            }
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.send(Message::Enabled(enabled));
    }

    pub fn game_started(&self, game: Game) {
        self.send(Message::Started(game));
    }

    /// A game's log line: when it says the player went somewhere else, the presence follows.
    pub fn game_log(&self, instance_id: &str, line: &str) {
        if self.tx.is_none() {
            return;
        }
        if let Some((place, from_orbit)) = place_from_log(line) {
            self.send(Message::Moved(instance_id.to_string(), place, from_orbit));
        }
    }

    pub fn game_stopped(&self, instance_id: &str) {
        self.send(Message::Stopped(instance_id.to_string()));
    }

    fn send(&self, message: Message) {
        if let Some(tx) = &self.tx {
            let _ = tx.send(message);
        }
    }
}

fn loader_label(loader: LoaderKind) -> &'static str {
    match loader {
        LoaderKind::Vanilla => "Vanilla",
        LoaderKind::Fabric => "Fabric",
        LoaderKind::Quilt => "Quilt",
        LoaderKind::Forge => "Forge",
        LoaderKind::NeoForge => "NeoForge",
    }
}

/// The two lines shown under the app name: what is being played, then where.
fn lines(game: Option<&Game>) -> (String, String) {
    match game {
        Some(game) => (
            format!("Playing {}", game.name),
            match &game.place {
                Place::Server(Some(server)) => format!("On {server}"),
                Place::Server(None) => "On a server".into(),
                Place::Realms => "On Realms".into(),
                Place::Singleplayer => "In a singleplayer world".into(),
                Place::Menus => "In the menus".into(),
                Place::Unknown => format!("Minecraft {} · {}", game.game_version, loader_label(game.loader)),
            },
        ),
        None => ("In the launcher".into(), "Picking what to play".into()),
    }
}

fn run(app_id: &str, mut enabled: bool, rx: mpsc::Receiver<Message>) {
    let launcher_started = chrono::Utc::now().timestamp();
    // Most recently started last; the newest game is the one shown.
    let mut games: Vec<Game> = Vec::new();
    let mut client: Option<DiscordIpcClient> = None;

    loop {
        // Push the current state, connecting first when needed.
        if enabled {
            if client.is_none() {
                let mut fresh = DiscordIpcClient::new(app_id);
                match fresh.connect() {
                    Ok(()) => {
                        log::info!("connected to Discord for Rich Presence");
                        client = Some(fresh);
                    }
                    // Discord isn't running: try again later, silently.
                    Err(error) => log::debug!("Discord not reachable: {error}"),
                }
            }
            if let Some(connected) = client.as_mut() {
                let game = games.last();
                let (details, state) = lines(game);
                let activity = Activity::new()
                    .details(details)
                    .state(state)
                    .timestamps(Timestamps::new().start(game.map_or(launcher_started, |g| g.started)))
                    .assets(Assets::new().large_image(LARGE_IMAGE).large_text("Orbit Launcher"))
                    .buttons(BUTTONS.iter().map(|&(label, url)| Button::new(label, url)).collect());
                if let Err(error) = connected.set_activity(activity) {
                    // Discord quit or restarted: drop the pipe and reconnect next round.
                    log::info!("lost the Discord connection: {error}");
                    let _ = connected.close();
                    client = None;
                }
            }
        } else if let Some(mut connected) = client.take() {
            let _ = connected.clear_activity();
            let _ = connected.close();
        }

        // Wait for a change. Meanwhile retry a missing connection, and re-send
        // a live one now and then so a restarted Discord is noticed.
        let wait = match (enabled, client.is_some()) {
            (true, false) => RETRY_EVERY,
            (true, true) => Duration::from_secs(60),
            (false, _) => Duration::from_secs(3600),
        };
        match rx.recv_timeout(wait) {
            Ok(Message::Enabled(value)) => enabled = value,
            Ok(Message::Started(game)) => {
                games.retain(|g| g.instance_id != game.instance_id);
                games.push(game);
            }
            Ok(Message::Stopped(id)) => games.retain(|g| g.instance_id != id),
            Ok(Message::Moved(id, place, from_orbit)) => {
                let Some(game) = games.iter_mut().find(|g| g.instance_id == id) else { continue };
                if from_orbit {
                    game.orbit_says = true;
                } else if game.orbit_says {
                    continue;
                }
                if game.place == place {
                    continue; // nothing new to tell Discord
                }
                game.place = place;
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    if let Some(mut connected) = client {
        let _ = connected.clear_activity();
        let _ = connected.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(place: Place) -> Game {
        Game {
            instance_id: "atm".into(),
            name: "All the Mods 10".into(),
            game_version: "1.21.1".into(),
            loader: LoaderKind::NeoForge,
            place,
            orbit_says: false,
            started: 0,
        }
    }

    #[test]
    fn presence_lines_describe_what_is_played() {
        assert_eq!(
            lines(Some(&game(Place::Unknown))),
            ("Playing All the Mods 10".into(), "Minecraft 1.21.1 · NeoForge".into())
        );
        assert_eq!(
            lines(Some(&game(Place::Server(Some("play.minearcade.org".into()))))).1,
            "On play.minearcade.org"
        );
        assert_eq!(lines(Some(&game(Place::Menus))).1, "In the menus");
        assert_eq!(lines(Some(&game(Place::Server(None)))).1, "On a server");
    }

    #[test]
    fn the_log_says_where_the_player_is() {
        let at = place_from_log;
        assert_eq!(at("[21:04:08] [Render thread/INFO]: Connecting to MC.Hypixel.net, 25565"), Some((Place::Server(Some("mc.hypixel.net".into())), false)));
        assert_eq!(at("[21:04:08] [Render thread/INFO]: Connecting to minekeep.net, 25565"), Some((Place::Server(None), false)));
        assert_eq!(at("[16:16:01] [Server thread/INFO]: Starting integrated minecraft server version 26.2"), Some((Place::Singleplayer, false)));
        assert_eq!(at("[17:23:06] [Server thread/INFO]: Stopping server"), Some((Place::Menus, false)));
        assert_eq!(at("[Server thread/INFO] [MinecraftServer]: Stopping server"), Some((Place::Menus, false)));
        assert_eq!(at("[Render thread/INFO] [class_412]: Connecting to play.cubecraft.net, 25565"), Some((Place::Server(Some("play.cubecraft.net".into())), false)));
        assert_eq!(at("[Server thread/INFO] [IntegratedServer]: Starting integrated minecraft server version 26.2"), Some((Place::Singleplayer, false)));
        assert_eq!(at("[Render thread/INFO] [Orbit Client]: [Orbit presence] singleplayer"), Some((Place::Singleplayer, true)));
        assert_eq!(at("[18:00:00] [Render thread/INFO]: [Orbit presence] menus"), Some((Place::Menus, true)));
        assert_eq!(at("[18:00:00] [Render thread/INFO]: [Orbit presence] server play.example.org:25570"), Some((Place::Server(None), true)));
        assert_eq!(at("[18:00:00] [Render thread/INFO]: [Orbit presence] server play.minearcade.org"), Some((Place::Server(Some("play.minearcade.org".into())), true)));
        assert_eq!(at("[18:00:00] [Render thread/INFO]: [Orbit presence] realms"), Some((Place::Realms, true)));
        assert_eq!(at("[21:04:11] [Render thread/INFO]: Loaded 4 advancements"), None);
    }

    #[test]
    fn private_addresses_stay_off_discord() {
        assert_eq!(shown_address("203.0.113.7:25565"), None);
        assert_eq!(shown_address("192.168.1.20"), None);
        assert_eq!(shown_address("[2001:db8::1]:25565"), None);
        assert_eq!(shown_address("localhost"), None);
        assert_eq!(shown_address("myserver.local"), None);
        assert_eq!(shown_address("Hypixel.NET"), Some("hypixel.net".into()));
        assert_eq!(shown_address("my-friends-smp.net"), None);
        assert_eq!(shown_address("evilhypixel.net"), None);
    }

    #[test]
    fn ask_to_join_gets_the_real_address() {
        assert_eq!(raw_address_from_log("[Render thread/INFO] [class_412]: Connecting to n-cal-2.folium.host, 25198"), Some(Some("n-cal-2.folium.host:25198".into())));
        assert_eq!(raw_address_from_log("[Render thread/INFO] [class_412]: Connecting to minekeep.net, 25565"), Some(Some("minekeep.net".into())));
        assert_eq!(raw_address_from_log("[Render thread/INFO] [Orbit Client]: [Orbit presence] server smp.example.net:25570"), Some(Some("smp.example.net:25570".into())));
        assert_eq!(raw_address_from_log("[Render thread/INFO] [Orbit Client]: [Orbit presence] menus"), Some(None));
        assert_eq!(raw_address_from_log("[Render thread/INFO]: Loaded 4 advancements"), None);
        assert_eq!(lines(None).0, "In the launcher");
    }
}
