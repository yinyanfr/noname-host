// Upstream's normal lobby fallback; never replace WebSocket or saved user preferences.
import { lib } from "/noname.js";
import { lobbyURL } from "/host/config.js";

lib.hallURL = lobbyURL;
