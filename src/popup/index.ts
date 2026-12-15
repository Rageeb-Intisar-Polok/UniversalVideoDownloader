interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

const list = document.getElementById("video-list")!;
const statusElement = document.getElementById("status")!;
const refresh = document.getElementById("refresh")!;

function renderVideos(videos: DetectedVideo[]): void {
    list.replaceChildren();

    statusElement.textContent = `${videos.length} video(s) detected`;

    if (videos.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty";
        empty.textContent = "No accessible video sources detected.";
        list.appendChild(empty);
        return;
    }

    videos.forEach(video => {
        const item = document.createElement("div");
        item.className = "video-item";

        const title = document.createElement("div");
        title.className = "video-title";
        title.textContent = video.title;

        const type = document.createElement("div");
        type.className = "video-type";
        type.textContent = video.type;

        const url = document.createElement("div");
        url.className = "video-url";
        url.textContent = video.url;
        url.title = video.url;

        if (
            video.type === "HLS Stream" ||
            video.type === "DASH Stream"
        ) {
            const note = document.createElement("div");
            note.className = "stream-note";
            note.textContent = "Stream detected. Stream downloading is not supported yet.";
            item.append(title, type, url, note);
        } else {
            const button = document.createElement("button");
            button.className = "download";
            button.textContent = "Download";

            button.addEventListener("click", () => {
                button.disabled = true;
                button.textContent = "Starting download...";

                chrome.runtime.sendMessage({
                    type: "DOWNLOAD_VIDEO",
                    video
                }, response => {
                    if (chrome.runtime.lastError || !response?.success) {
                        button.textContent = "Download failed";
                        button.disabled = false;
                        return;
                    }

                    button.textContent = "Download started";
                });
            });

            item.append(title, type, url, button);
        }
        list.appendChild(item);
    });
}

function loadVideos(): void {
    statusElement.textContent = "Scanning current page...";

    chrome.runtime.sendMessage({
        type: "GET_VIDEOS"
    }, response => {
        if (chrome.runtime.lastError) {
            statusElement.textContent = "Unable to retrieve videos.";
            return;
        }

        renderVideos(response?.videos ?? []);
    });
}

function refreshDetection(): void {
    chrome.tabs.query({
        active: true,
        currentWindow: true
    }, tabs => {
        const tabId = tabs[0]?.id;

        if (tabId === undefined) {
            statusElement.textContent = "No active tab.";
            return;
        }

        chrome.tabs.sendMessage(tabId, {
            type: "REFRESH_DETECTION"
        }, () => {
            if (chrome.runtime.lastError) {
                statusElement.textContent = "This page cannot be scanned.";
                return;
            }

            loadVideos();
        });
    });
}

refresh.addEventListener("click", refreshDetection);

refreshDetection();