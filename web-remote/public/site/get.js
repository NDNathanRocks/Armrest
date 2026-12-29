// The download page: a small remote that works, and what fits the visitor's own device.
(() => {
  const ua = navigator.userAgent;
  const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1; // an iPad says it is a Mac
  const os = /Android|iPhone|iPad|iPod/.test(ua) || touchMac ? "phone" : /Windows/.test(ua) ? "windows" : /Macintosh/.test(ua) ? "mac" : "other";
  document.documentElement.dataset.os = os;

  document.addEventListener("DOMContentLoaded", () => {
    const $ = (id) => document.getElementById(id);

    // ---- the download ----
    const download = $("download");
    const started = () => {
      $("after").hidden = false;
    };
    download?.addEventListener("click", started);
    document.querySelector("[data-download]")?.addEventListener("click", started);
    const share = $("share");
    if (share && os === "phone") {
      // a phone cannot run it: the useful thing is to get the page onto the computer
      share.hidden = false;
      share.classList.add("lit");
      download.classList.remove("lit");
      share.parentElement.prepend(share);
      const link = `${location.origin}/get.html`;
      share.addEventListener("click", async () => {
        try {
          if (navigator.share) await navigator.share({ title: "Get Armrest", url: link });
          else {
            await navigator.clipboard.writeText(link);
            share.textContent = "Link copied";
          }
        } catch (error) {
          if (error.name !== "AbortError") share.textContent = link.replace("https://", "");
        }
      });
    }

    // ---- the room ----
    const LONG = 120;
    const LINES = [
      [0, "The birds are up before us."],
      [30, "Is that the kettle?"],
      [60, "Stay. There's nowhere to be."],
      [90, "One more episode, then."],
    ];
    const PHRASES = [
      ["Turn on subtitles", () => subtitles(true)],
      ["Skip ahead 30 seconds", () => jump(30)],
      ["Volume to 20", () => loud(20)],
      ["Go back 30 seconds", () => jump(-30)],
    ];
    const room = $("room");
    const seek = $("seek");
    const volume = $("volume");
    let at = Number(seek.value);
    let playing = false;
    let captions = false;
    let last = 0;
    let quiet = 0;
    let phrase = 0;
    let talking = 0;

    const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
    const fill = (bar) => bar.style.setProperty("--v", `${(100 * (bar.value - bar.min)) / (bar.max - bar.min)}%`);

    function draw() {
      const p = at / LONG;
      const up = Math.sin(Math.PI * p);
      room.style.setProperty("--x", `${40 + 560 * p}px`);
      room.style.setProperty("--y", `${262 - 190 * up}px`);
      room.style.setProperty("--day", up.toFixed(3));
      seek.value = at;
      seek.setAttribute("aria-valuetext", `${clock(at)} of ${clock(LONG)}`);
      fill(seek);
      $("at").textContent = clock(at);
      $("left").textContent = `-${clock(LONG - Math.floor(at))}`;
      const line = LINES.findLast(([from]) => at >= from)[1];
      if ($("caption").textContent !== line) $("caption").textContent = line;
    }
    function tell(text) {
      $("note").textContent = text;
      $("note").classList.add("on");
      clearTimeout(quiet);
      quiet = setTimeout(() => $("note").classList.remove("on"), 1800);
    }
    function frame(now) {
      if (!playing) return;
      at = Math.min(LONG, at + Math.min(now - last, 1000) / 1000);
      last = now;
      draw();
      if (at >= LONG) play(false);
      else requestAnimationFrame(frame);
    }
    function play(on) {
      if (on && at >= LONG) at = 0;
      playing = on;
      room.toggleAttribute("data-playing", on);
      room.dataset.lights = on ? "low" : "up"; // the lamp dims when the film starts
      $("play").setAttribute("aria-label", on ? "Pause" : "Play");
      $("state").textContent = on ? "Playing" : "Paused";
      $("try").hidden = true;
      last = performance.now();
      if (on) requestAnimationFrame(frame);
    }
    function jump(by) {
      at = Math.max(0, Math.min(LONG, at + by));
      draw();
      tell(`${by > 0 ? "Forward" : "Back"} ${Math.abs(by)} seconds`);
    }
    function loud(to) {
      volume.value = to;
      fill(volume);
      $("percent").textContent = `${to}%`;
      tell(`Volume ${to}%`);
    }
    function subtitles(on) {
      captions = on;
      $("caption").hidden = !on;
      $("subs").setAttribute("aria-pressed", String(on));
      tell(on ? "Subtitles on" : "Subtitles off");
    }

    $("play").addEventListener("click", () => {
      play(!playing);
      tell(playing ? "Playing" : "Paused");
    });
    $("back").addEventListener("click", () => jump(-10));
    $("forward").addEventListener("click", () => jump(10));
    seek.addEventListener("input", () => {
      at = Number(seek.value);
      draw();
    });
    volume.addEventListener("input", () => loud(Number(volume.value)));
    $("subs").addEventListener("click", () => subtitles(!captions));
    $("dark").addEventListener("click", () => {
      const off = room.dataset.screen !== "off";
      room.dataset.screen = off ? "off" : "on";
      $("dark").setAttribute("aria-pressed", String(off));
    });
    $("mic").addEventListener("click", () => {
      const [words, act] = PHRASES[phrase];
      phrase = (phrase + 1) % PHRASES.length;
      clearTimeout(talking);
      $("said").textContent = words;
      $("said").parentElement.classList.add("heard");
      talking = setTimeout(act, 700);
    });
    fill(volume);
    draw();
    $("try").hidden = false;
  });
})();
