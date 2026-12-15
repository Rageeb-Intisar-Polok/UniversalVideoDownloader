interface DetectedVideo {
    url: string;
    title: string;
    type: string;
}

interface DownloadResponse {
    success: boolean;
    error?: string;
    fileName?: string;
    filePath?: string;
}

const list = document.getElementById("video-list")!;
const statusElement = document.getElementById("status")!;
const refresh = document.getElementById("refresh")!;
const currentPageDownload =
    document.getElementById("download-current-page") as HTMLButtonElement;

function showDownloadResult(
    button: HTMLButtonElement,
    response: DownloadResponse | undefined
): void {
    const error = chrome.runtime.lastError;

    if (error || !response?.success) {
        button.disabled = false;
        button.textContent = "Download failed";
        statusElement.textContent =
            response?.error || error?.message || "Download failed.";
        return;
    }

    button.textContent = "Download complete";
    statusElement.textContent = `Saved: ${response.fileName}`;
}

function startDownload(
    url: string,
    button: HTMLButtonElement,
    messageType: string,
    video?: DetectedVideo
): void {
    button.disabled = true;
    button.textContent = "Downloading...";

    chrome.runtime.sendMessage({
        type: messageType,
        ...(video ? { video } : {})
    }, (response: DownloadResponse) => {
        showDownloadResult(button, response);
    });
}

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

        const button = document.createElement("button");
        button.className = "download";
        button.textContent = "Download";

        button.addEventListener("click", () => {
            startDownload(
                video.url,
                button,
                "DOWNLOAD_VIDEO",
                video
            );
        });

        item.append(title, type, url, button);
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

currentPageDownload.addEventListener("click", () => {
    startDownload(
        "",
        currentPageDownload,
        "DOWNLOAD_CURRENT_PAGE"
    );
});

refresh.addEventListener("click", refreshDetection);

refreshDetection();