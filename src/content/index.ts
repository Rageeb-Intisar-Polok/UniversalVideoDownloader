interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

const attachedVideos = new WeakSet<HTMLVideoElement>();

const HEARTBEAT_INTERVAL_MS = 10_000;

let scanTimer: ReturnType<typeof setTimeout> | undefined;
let lastReportedSignature = "";
let hasReported = false;

function isValidVideoUrl(url: string): boolean {
    return /^https?:\/\//i.test(url);
}

function addVideo(
    videos: Map<string, DetectedVideo>,
    url: string,
    title: string,
    type: string
): void {
    if (!isValidVideoUrl(url)) return;

    videos.set(url, {
        url,
        title: title.trim() || document.title || "Untitled video",
        type
    });
}

function detectVideos(): DetectedVideo[] {
    const videos = new Map<string, DetectedVideo>();

    document.querySelectorAll("video").forEach(video => {
        const title =
            video.getAttribute("title") ||
            video.getAttribute("aria-label") ||
            document.title ||
            "Untitled video";

        if (video.currentSrc) {
            addVideo(videos, video.currentSrc, title, "HTML5 Video");
        }

        if (video.src) {
            addVideo(videos, video.src, title, "HTML5 Video");
        }

        video.querySelectorAll("source").forEach(source => {
            if (source.src) {
                addVideo(videos, source.src, title, "HTML5 Video");
            }
        });
    });

    document.querySelectorAll("a[href]").forEach(element => {
        const anchor = element as HTMLAnchorElement;
        const url = anchor.href;

        if (/\.(mp4|webm|ogg)(\?.*)?(#.*)?$/i.test(url)) {
            addVideo(
                videos,
                url,
                anchor.textContent?.trim() || document.title || "Video",
                "Direct Video"
            );
        }
    });

    return Array.from(videos.values());
}

async function reportVideos(force = false): Promise<void> {
    const videos = detectVideos();
    const signature = JSON.stringify(videos);

    if (!force && hasReported && signature === lastReportedSignature) {
        return;
    }

    lastReportedSignature = signature;
    hasReported = true;

    try {
        await chrome.runtime.sendMessage({
            type: "VIDEOS_DETECTED",
            videos
        });
    } catch {
        // Background service worker may be temporarily unavailable.
    }
}

function sendHeartbeat(): void {
    try {
        void chrome.runtime.sendMessage({
            type: "FRAME_HEARTBEAT"
        }).catch(() => {
            // Background service worker may be temporarily unavailable.
        });
    } catch {
        // Extension context may have been invalidated after an extension reload.
        // Refreshing the webpage will inject a fresh content script.
    }
}

function scheduleScan(): void {
    if (scanTimer) {
        clearTimeout(scanTimer);
    }

    scanTimer = setTimeout(() => {
        scanTimer = undefined;
        attachVideoListeners();
        void reportVideos();
    }, 350);
}

function attachVideoListeners(): void {
    document.querySelectorAll("video").forEach(video => {
        if (attachedVideos.has(video)) return;

        attachedVideos.add(video);

        const events = [
            "loadstart",
            "loadedmetadata",
            "durationchange",
            "canplay",
            "play",
            "playing",
            "emptied",
            "error"
        ];

        events.forEach(eventName => {
            video.addEventListener(eventName, scheduleScan);
        });
    });
}

// Initial detection and heartbeat.
attachVideoListeners();
void reportVideos(true);
sendHeartbeat();

// Periodically confirm that this frame is still active.
setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

// Periodically reconcile video sources that may change through JavaScript.
setInterval(() => {
    attachVideoListeners();
    void reportVideos();
}, 3000);

// Watch for DOM changes and source updates.
const observer = new MutationObserver(() => {
    scheduleScan();
});

if (document.documentElement) {
    observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
            "src",
            "type",
            "title",
            "aria-label"
        ]
    });
}

// Allow popup to request a fresh scan.
chrome.runtime.onMessage.addListener(
    (message, _sender, sendResponse) => {
        if (message.type === "REFRESH_DETECTION") {
            attachVideoListeners();

            void reportVideos(true).then(() => {
                sendResponse({ success: true });
            });

            return true;
        }
    }
);