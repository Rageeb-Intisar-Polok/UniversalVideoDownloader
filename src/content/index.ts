interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

function detectVideos(): DetectedVideo[] {
    const videos = new Map<string, DetectedVideo>();

    document.querySelectorAll("video").forEach(video => {
        const sources: string[] = [];

        if (video.currentSrc) sources.push(video.currentSrc);
        if (video.src) sources.push(video.src);

        video.querySelectorAll("source").forEach(source => {
            if (source.src) sources.push(source.src);
        });

        sources.forEach(url => {
            if (!url || !/^https?:/i.test(url)) return;

            videos.set(url, {
                url,
                title: video.getAttribute("title") ||
                       document.title ||
                       "Untitled video",
                type: "HTML5 Video"
            });
        });
    });

    document.querySelectorAll("a[href]").forEach(element => {
        const anchor = element as HTMLAnchorElement;
        const url = anchor.href;

        if (!/^https?:/i.test(url)) return;

        if (/\.(mp4|webm|ogg)(\?.*)?$/i.test(url)) {
            videos.set(url, {
                url,
                title: anchor.textContent?.trim() ||
                       document.title ||
                       "Video",
                type: "Direct Video"
            });
        }
    });

    return Array.from(videos.values());
}

function reportVideos(): Promise<void> {
    return chrome.runtime.sendMessage({
        type: "VIDEOS_DETECTED",
        videos: detectVideos()
    }).then(() => undefined).catch(() => undefined);
}

// Initial detection
void reportVideos();

// Observe dynamically added video elements.
// Debouncing avoids excessive scanning on busy pages.
let scanTimer: ReturnType<typeof setTimeout> | undefined;

const observer = new MutationObserver(() => {
    if (scanTimer) clearTimeout(scanTimer);

    scanTimer = setTimeout(() => {
        void reportVideos();
    }, 300);
});

if (document.documentElement) {
    observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src"]
    });
}

// Allow popup to request fresh detection
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "REFRESH_DETECTION") {
        reportVideos().then(() => {
            sendResponse({ success: true });
        });

        return true;
    }
});