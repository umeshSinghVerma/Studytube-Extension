// ---------------------------------------------------------------------------
// Extension-context liveness guard
// ---------------------------------------------------------------------------
// When the user clicks "Reload" in chrome://extensions, or Chrome updates the
// extension, the service worker + bundle on disk get a fresh identity. Any
// content script already injected into a YouTube tab keeps its DOM references
// and timers, but its `chrome.*` bridge is severed — calling `chrome.storage`
// then throws "Extension context invalidated."
//
// We detect the severed bridge in two ways:
//   1. `chrome.runtime?.id` becomes undefined.
//   2. A no-op port we open at startup receives `onDisconnect` the moment
//      the SW is torn down (instant signal, doesn't wait for next chrome.*
//      call).
// On detection we tear down: clear the polling interval, remove the
// screenshot button, remove the keydown listener. The page is left clean
// and the (now-stale) script no longer throws on every heartbeat.
// ---------------------------------------------------------------------------

/** True iff our connection to the extension host is still alive. */
function isExtensionContextValid() {
    try {
        return Boolean(chrome?.runtime?.id);
    } catch {
        return false;
    }
}

/** Keeps any `chrome.*` call from throwing after the SW has been torn down. */
function safeChromeCall(fn, fallback) {
    if (!isExtensionContextValid()) return fallback;
    try {
        return fn();
    } catch (e) {
        if (String(e?.message || e).includes("Extension context invalidated")) {
            handleContextInvalidated();
            return fallback;
        }
        throw e;
    }
}

let __studytubeContextDead = false;
function handleContextInvalidated() {
    if (__studytubeContextDead) return;
    __studytubeContextDead = true;
    // Silent teardown — the background service worker re-injects a fresh
    // content.js on install/update (see background.ts → onInstalled),
    // so the user never actually loses the screenshot button.
    //
    // Important: we deliberately DO NOT remove `#screenshot-button` from
    // the DOM here. If we did, the auto-reinjected script would briefly
    // observe a missing button, and in the gap between "old tears down"
    // and "new ticks its watchdog" the UI would flicker. The old button's
    // click handler is already dead anyway — the fresh script will swap
    // it out for a live one inside its first `addCaptureButton()` call,
    // which replaces any existing element with the same id.
    try { clearInterval(interval); } catch {}
    try { document.removeEventListener("keydown", handleKeyDown); } catch {}
    try { document.getElementById("drawing-section")?.remove(); } catch {}
    try { document.getElementById("soltoast")?.remove(); } catch {}
}

// Open a liveness port to the SW. When the extension is reloaded Chrome
// fires `onDisconnect` on this port *immediately*, giving us an instant
// teardown signal rather than waiting for the next chrome.* call.
try {
    const livenessPort = chrome.runtime.connect({ name: "studytube-content-liveness" });
    livenessPort.onDisconnect.addListener(() => handleContextInvalidated());
} catch {
    // If connect() throws right now the context is already dead — mark it.
    handleContextInvalidated();
}

async function saveImage(videoId, imgUrl, imgText, ytLink, timestamp, videoHeading,channelName,videoDuration) {
    if (!isExtensionContextValid()) {
        handleContextInvalidated();
        alert("StudyTube was reloaded. Please refresh this YouTube tab before capturing more notes.");
        return;
    }
    const data = await chrome.storage.local.get(["userData"]);
    const previousData = data.userData;
    const updatedAt = JSON.stringify(new Date());
    if (previousData) {
        const previousVideoData = previousData[videoId];
        let updatedData;
        if (previousVideoData) {
            const sortedData = [...previousData[videoId].data, { imgUrl, imgText, ytLink, timestamp }].sort((a, b) => a.timestamp - b.timestamp);
            updatedData = {
                ...previousData,
                [videoId]: {
                    channelName:channelName,
                    videoDuration:videoDuration,
                    heading: videoHeading,
                    data: sortedData,
                    updatedAt
                }
            };
        } else {
            updatedData = {
                ...previousData,
                [videoId]: {
                    heading: videoHeading,
                    channelName:channelName,
                    videoDuration:videoDuration,
                    data: [{ imgUrl, imgText, ytLink, timestamp }],
                    updatedAt
                }
            };
        }
        chrome.storage.local.set({ userData: updatedData }).then(() => {
            const drawingSection = document.getElementById('drawing-section');
            if (drawingSection) {
                drawingSection.remove();
            }
        }).catch((e) => {
            console.log("error in updating userData", e);
            if (String(e?.message || e).includes("Extension context invalidated")) handleContextInvalidated();
        })
    } else {
        chrome.storage.local.set({
            userData: {
                [videoId]: {
                    channelName:channelName,
                    videoDuration:videoDuration,
                    heading: videoHeading,
                    data: [{ imgUrl, imgText, ytLink, timestamp }],
                    updatedAt
                }
            }
        }).then(() => {
            const drawingSection = document.getElementById('drawing-section');
            if (drawingSection) {
                document.body.removeChild(drawingSection);
            }
        }).catch((e) => {
            console.log("error in updating userData", e);
            if (String(e?.message || e).includes("Extension context invalidated")) handleContextInvalidated();
        })
    }
}
let getPlayingScreenshot = () => {
    let video = document.getElementsByTagName('video')[0];
    let channelName = document.querySelector("ytd-channel-name yt-formatted-string")?.getAttribute("title");
    let videoDuration = document.querySelector(".ytp-time-duration")?.textContent.trim()

    if (video) {
        const REDUCE_RATIO = 1;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0);
        ctx.canvas.toBlob((blob) => {
            const newFile = new File([blob], 'testing', {
                type: 'image/jpeg',
                lastModified: Date.now(),
            });
            const reader2 = new FileReader();
            reader2.addEventListener('loadend', async (e) => {
                const currentLocation = window.location.href;
                const queryParameters = currentLocation.split("?")[1];
                const urlParameters = new URLSearchParams(queryParameters);
                let currentVideo = urlParameters.get("v");
                let currentList = urlParameters.get("list");
                let currentIndex = urlParameters.get('index');

                const newFileSrc = e.target.result;
                const timestamp = document.getElementsByTagName('video')[0].currentTime;
                const Note = await TOAST('Screenshot Captured', 3);
                const videoTitle = document.querySelector('#above-the-fold yt-formatted-string').textContent;
                if (videoTitle) {
                    let VideoLink;
                    if (currentList) {
                        if (currentIndex) {
                            VideoLink = 'https://www.youtube.com/watch?v=' + currentVideo + "&list=" + currentList + "&index=" + currentIndex + "&t=" + timestamp + "s"
                        } else {
                            const firstIndex = 1;
                            VideoLink = 'https://www.youtube.com/watch?v=' + currentVideo + "&list=" + currentList + "&index=" + firstIndex + "&t=" + timestamp + "s"
                        }
                    } else {
                        VideoLink = 'https://www.youtube.com/watch?v=' + currentVideo + "&t=" + timestamp + "s"
                    }
                    await saveImage(currentVideo, newFileSrc, Note, VideoLink, timestamp, videoTitle, channelName, videoDuration);
                }
            });
            reader2.readAsDataURL(newFile);
        }, 'image/jpeg', REDUCE_RATIO);
    }
}
let getEditScreenshot = () => {
    return new Promise((resolve, reject) => {
        let video = document.getElementsByTagName('video')[0];
        if (!video) {
            reject("No video element found");
            return;
        }

        const REDUCE_RATIO = 1;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0);
        ctx.canvas.toBlob((blob) => {
            const newFile = new File([blob], 'testing', {
                type: 'image/jpeg',
                lastModified: Date.now(),
            });
            const reader2 = new FileReader();
            reader2.addEventListener('loadend', async (e) => {
                const newFileSrc = e.target.result;
                resolve(newFileSrc);
            });
            reader2.readAsDataURL(newFile);
        }, 'image/jpeg', REDUCE_RATIO);
    });
}
async function TOAST(message, duration) {
    return new Promise(resolve => {
        const Toast = document.createElement('div');
        Toast.style.position = "absolute";
        Toast.id = "soltoast";
        Toast.style.top = "80px";
        Toast.style.right = "10px";
        Toast.style.backgroundColor = "black";
        Toast.style.color = "white";
        Toast.style.padding = "10px";
        Toast.style.borderRadius = "10px";
        Toast.style.zIndex = "999999999999999990000";

        const ToastHeader = document.createElement('div');
        ToastHeader.style.display = "flex";
        ToastHeader.style.justifyContent = "space-between";
        ToastHeader.style.alignItems = "center";
        ToastHeader.style.marginBottom = "10px";

        const ToastMessage = document.createElement('div');
        ToastMessage.innerHTML = message;
        ToastMessage.style.margin = "auto";
        ToastHeader.appendChild(ToastMessage);

        const CloseButton = document.createElement('button');
        CloseButton.innerHTML = 'X';
        CloseButton.style.backgroundColor = "black";
        CloseButton.style.color = "white";
        CloseButton.style.border = "none";
        CloseButton.style.borderRadius = "50%";
        CloseButton.style.width = "20px";
        CloseButton.style.height = "20px";
        CloseButton.style.display = "flex";
        CloseButton.style.justifyContent = "center";
        CloseButton.style.alignItems = "center";
        CloseButton.onclick = () => {
            if (document.getElementById('movie_player').contains(Toast)) {
                document.getElementById('movie_player').removeChild(Toast);
                document.getElementsByTagName('video')[0].play();
                resolve(ToastInNote.value);
            }
        }
        ToastHeader.appendChild(CloseButton);
        Toast.appendChild(ToastHeader);

        const ToastInNote = document.createElement('textarea');
        ToastInNote.id = "ToastInNote";
        ToastInNote.onkeydown = (e) => {
            if (e.key === 'Enter' && e.ctrlKey) {
                if (document.getElementById('movie_player').contains(Toast)) {
                    document.getElementById('movie_player').removeChild(Toast);
                    document.getElementsByTagName('video')[0].play();
                    clearTimeout(timeout);
                    resolve(ToastInNote.value);
                }
            } else {
                document.getElementsByTagName('video')[0].pause();
                clearTimeout(timeout);
            }
            e.stopPropagation();
            e.stopImmediatePropagation();
        };
        ToastInNote.onkeyup = (e) => {
            e.stopPropagation();
            e.stopImmediatePropagation();
        };
        ToastInNote.style.backgroundColor = "black";
        ToastInNote.style.color = "white";
        ToastInNote.style.padding = "10px";
        ToastInNote.style.borderRadius = "10px";
        ToastInNote.style.zIndex = "10000";
        ToastInNote.placeholder = 'Add a note';
        Toast.appendChild(ToastInNote);

        const timeout = setTimeout(() => {
            if (document.getElementById('movie_player').contains(Toast)) {
                document.getElementById('movie_player').removeChild(Toast);
                resolve(ToastInNote.value);
            }
        }, 1000 * duration);


        document.getElementById('movie_player').appendChild(Toast);
        ToastInNote.focus();

        // Click event listener to detect clicks outside the toast
        document.getElementsByTagName('video')[0].addEventListener('click', (event) => {
            const arr = document.getElementById('soltoast');
            if (arr != null && arr != undefined && arr.contains(event.target) == false) {
                event.stopPropagation();
                document.getElementsByTagName('video')[0].play();
                if (document.getElementById('movie_player').contains(Toast)) {
                    document.getElementById('movie_player').removeChild(Toast);
                    resolve(ToastInNote.value);
                }
            }
        });
    });
}
async function handleKeyDown(e, videoId) {
    await keyBindings(e, videoId);
}
function addCaptureButton() {
    let captureButton = document.getElementById('screenshot-button');
    if (captureButton) {
        captureButton.remove();
    }
    const button = document.createElement('button');
    button.innerHTML = `<svg width="32px" height="51px" viewBox="-2.4 -2.4 28.80 28.80" fill="none" xmlns="http://www.w3.org/2000/svg"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g><g id="SVGRepo_iconCarrier"> <g id="File / Note_Edit"> <path id="Vector" d="M10.0002 4H7.2002C6.08009 4 5.51962 4 5.0918 4.21799C4.71547 4.40973 4.40973 4.71547 4.21799 5.0918C4 5.51962 4 6.08009 4 7.2002V16.8002C4 17.9203 4 18.4801 4.21799 18.9079C4.40973 19.2842 4.71547 19.5905 5.0918 19.7822C5.5192 20 6.07899 20 7.19691 20H16.8031C17.921 20 18.48 20 18.9074 19.7822C19.2837 19.5905 19.5905 19.2839 19.7822 18.9076C20 18.4802 20 17.921 20 16.8031V14M16 5L10 11V14H13L19 8M16 5L19 2L22 5L19 8M16 5L19 8" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path> </g> </g></svg>`;
    button.id = 'screenshot-button';
    button.addEventListener('click', () => {
        getPlayingScreenshot();
    });
    button.classList.add('ytp-button');
    button.style.display = "inline-flex";
    button.style.alignItems = "center";
    button.style.justifyContent = "center";
    button.onmousedown = () => {
        button.style.scale = '0.9';
    }
    button.onmouseup = () => {
        button.style.scale = '1';
    }

    let LeftControls = document.querySelector('.ytp-right-controls');
    if (LeftControls) {
        LeftControls.prepend(button);
    }
}
async function keyBindings(e, currentVideo) {
    if (e.key === 'b' && e.ctrlKey) {
        getPlayingScreenshot(currentVideo);
    } else if (e.key === 'i' && e.ctrlKey) {
        document.getElementsByTagName('video')[0].pause();
        const section = document.createElement('section');
        section.id = "drawing-section";
        section.style.position = "absolute";
        section.style.overflow = "hidden";
        section.style.top = "0";
        section.style.zIndex = '99999999999';
        section.style.left = "50%";
        section.style.transform = "translateX(-50%)";
        section.style.height = "100%";
        section.display = "flex";

        const toolbar = document.createElement('div');
        toolbar.style.display = "flex";
        toolbar.style.gap = "20px";
        toolbar.style.justifyContent = "center";
        toolbar.style.alignItems = 'center';
        toolbar.style.position = "absolute";
        toolbar.style.top = "0";
        toolbar.style.left = "0";
        toolbar.style.width = "100%";
        toolbar.style.padding = "5px";
        toolbar.style.backgroundColor = 'transparent';


        const ColorInput = document.createElement('input');
        ColorInput.type = "color";
        ColorInput.id = "stroke";
        ColorInput.style.width = "50px";
        ColorInput.value = "#000000";
        ColorInput.style.marginBottom = "10px";
        toolbar.appendChild(ColorInput);


        const LineWidth = document.createElement('input');
        LineWidth.id = "lineWidth";
        LineWidth.type = "number";
        LineWidth.style.width = "50px";
        LineWidth.value = '2';
        LineWidth.style.marginBottom = "10px";
        toolbar.appendChild(LineWidth);

        const GetButton = document.createElement('button');
        GetButton.id = "get";
        GetButton.innerHTML = `<svg height="40px" viewBox="0 0 1024 1024" class="icon"  version="1.1" xmlns="http://www.w3.org/2000/svg"><path d="M853.333333 874.666667H170.666667c-46.933333 0-85.333333-38.4-85.333334-85.333334V234.666667c0-46.933333 38.4-85.333333 85.333334-85.333334h682.666666c46.933333 0 85.333333 38.4 85.333334 85.333334v554.666666c0 46.933333-38.4 85.333333-85.333334 85.333334z" fill="#8CBCD6" /><path d="M746.666667 341.333333m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" fill="#B3DDF5" /><path d="M426.666667 341.333333L192 682.666667h469.333333z" fill="#9AC9E3" /><path d="M661.333333 469.333333l-170.666666 213.333334h341.333333z" fill="#B3DDF5" /><path d="M810.666667 810.666667m-213.333334 0a213.333333 213.333333 0 1 0 426.666667 0 213.333333 213.333333 0 1 0-426.666667 0Z" fill="#43A047" /><path d="M768 682.666667h85.333333v256h-85.333333z" fill="#FFFFFF" /><path d="M682.666667 768h256v85.333333H682.666667z" fill="#FFFFFF" /></svg>`;

        GetButton.style.cursor = "pointer";
        GetButton.addEventListener('mousedown', function () {
            GetButton.style.scale = '0.9';
        });
        GetButton.addEventListener('mouseup', function () {
            GetButton.style.scale = '1';
        }
        );
        toolbar.appendChild(GetButton);

        section.appendChild(toolbar);

        const drawingBoard = document.createElement('div');
        drawingBoard.classList.add('drawing-board');
        const canvas = document.createElement('canvas');
        canvas.id = "drawing-board";

        drawingBoard.appendChild(canvas);
        section.appendChild(drawingBoard);

        const ctx = canvas.getContext('2d');

        const canvasOffsetX = canvas.offsetLeft;
        const canvasOffsetY = canvas.offsetTop;
        const body = document.body;
        canvas.width = window.innerWidth - canvasOffsetX;
        canvas.height = window.innerHeight - canvasOffsetY;

        var background = new Image();
        background.src = await getEditScreenshot();

        // Make sure the image is loaded first otherwise nothing will draw.
        background.onload = function () {
            ctx.drawImage(background, 0, 0, canvas.width, canvas.height);
        }

        let isPainting = false;
        // let lineWidth = 2;
        let startX;
        let startY;
        let channelName = document.querySelector("ytd-channel-name yt-formatted-string")?.getAttribute("title");
        let videoDuration = document.querySelector(".ytp-time-duration")?.textContent.trim()

        GetButton.addEventListener('click', e => {
            const REDUCE_RATIO = 1;
            ctx.canvas.toBlob((blob) => {
                const newFile = new File([blob], 'testing', {
                    type: 'image/jpeg',
                    lastModified: Date.now(),
                });
                const reader2 = new FileReader();
                reader2.addEventListener('loadend', async (e) => {
                    const currentLocation = window.location.href;
                    const queryParameters = currentLocation.split("?")[1];
                    const urlParameters = new URLSearchParams(queryParameters);
                    let currentVideo = urlParameters.get("v");
                    let currentList = urlParameters.get("list");
                    let currentIndex = urlParameters.get('index');
                    GetButton.innerHTML = "Loading...."
                    const newFileSrc = e.target.result;
                    const timestamp = document.getElementsByTagName('video')[0].currentTime;
                    const videoTitle = document.querySelector('#above-the-fold yt-formatted-string').textContent;
                    let VideoLink;
                    if (videoTitle) {
                        if (currentList) {
                            if (currentIndex) {
                                VideoLink = 'https://www.youtube.com/watch?v=' + currentVideo + "&list=" + currentList + "&index=" + currentIndex + "&t=" + timestamp + "s";
                            } else {
                                const firstIndex = 1;
                                VideoLink = 'https://www.youtube.com/watch?v=' + currentVideo + "&list=" + currentList + "&index=" + firstIndex + "&t=" + timestamp + "s"
                            }
                        } else {
                            VideoLink = 'https://www.youtube.com/watch?v=' + currentVideo + "&t=" + timestamp + "s"
                        }
                        await saveImage(currentVideo, newFileSrc, "", VideoLink, timestamp, videoTitle,channelName,videoDuration);
                    }
                    GetButton.innerHTML = `<svg height="40px" viewBox="0 0 1024 1024" class="icon"  version="1.1" xmlns="http://www.w3.org/2000/svg"><path d="M853.333333 874.666667H170.666667c-46.933333 0-85.333333-38.4-85.333334-85.333334V234.666667c0-46.933333 38.4-85.333333 85.333334-85.333334h682.666666c-46.933333 0-85.333333 38.4-85.333334 85.333334v554.666666c0 46.933333 38.4 85.333333 85.333334 85.333334z" fill="#8CBCD6" /><path d="M746.666667 341.333333m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" fill="#B3DDF5" /><path d="M426.666667 341.333333L192 682.666667h469.333333z" fill="#9AC9E3" /><path d="M661.333333 469.333333l-170.666666 213.333334h341.333333z" fill="#B3DDF5" /><path d="M810.666667 810.666667m-213.333334 0a213.333333 213.333333 0 1 0 426.666667 0 213.333333 213.333333 0 1 0-426.666667 0Z" fill="#43A047" /><path d="M768 682.666667h85.333333v256h-85.333333z" fill="#FFFFFF" /><path d="M682.666667 768h256v85.333333H682.666667z" fill="#FFFFFF" /></svg>`;
                    document.getElementsByTagName('video')[0].play();
                });
                reader2.readAsDataURL(newFile);
            }, 'image/jpeg', REDUCE_RATIO);

            // ctx.clearRect(0, 0, canvas.width, canvas.height);
        });

        let lineWidth = 2;

        toolbar.addEventListener('change', e => {
            if (e.target.id === 'stroke') {
                ctx.strokeStyle = e.target.value;
            }

            if (e.target.id === 'lineWidth') {
                lineWidth = e.target.value;
            }

        });

        const draw = (e) => {
            if (!isPainting) {
                return;
            }

            ctx.lineWidth = lineWidth;
            ctx.lineCap = 'round';

            ctx.lineTo(e.clientX - canvasOffsetX, e.clientY);
            ctx.stroke();
        }

        canvas.addEventListener('mousedown', (e) => {
            isPainting = true;
            startX = e.clientX;
            startY = e.clientY;
        });

        canvas.addEventListener('mouseup', e => {
            isPainting = false;
            ctx.stroke();
            ctx.beginPath();
        });

        canvas.addEventListener('mousemove', draw);

        if (!document.getElementById('drawing-section')) {
            document.body.prepend(section);
        }
    }
}


function addFunctionalities() {
    addCaptureButton();
    document.removeEventListener('keydown', handleKeyDown);
    document.addEventListener('keydown', handleKeyDown);
}

// Fire once immediately — don't make the user wait up to 1s for the first
// setInterval tick after a tab load or a background re-injection.
if (isExtensionContextValid()) {
    // Force-replace any stale button from a previous (dead) script instance
    // so the click handler is live. `addCaptureButton` already removes an
    // existing #screenshot-button before creating a new one, so this is safe
    // to call even when a button is already present.
    addFunctionalities();
}

// Keep a lightweight watchdog running forever. Two things can invalidate the
// button at runtime: (1) YouTube re-renders the right-controls on SPA
// navigation (watch→watch, watch→home→watch, etc.) and drops our injected
// element; (2) the user resizes the player. Polling once a second catches
// both without a MutationObserver and costs essentially nothing.
const interval = setInterval(() => {
    // Stop the moment the extension is reloaded — otherwise we spam the
    // console with "Extension context invalidated" every second.
    if (!isExtensionContextValid()) {
        handleContextInvalidated();
        return;
    }
    if (!document.getElementById('screenshot-button')) {
        addFunctionalities();
    }
}, 1000)
