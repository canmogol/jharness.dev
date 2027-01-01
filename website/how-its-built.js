// "How JHarness is built" (spec 266): walks through the stations of a change, one after the other, when the visitor asks for it.
(function () {
  "use strict";
  var bar = document.getElementById("walk");
  var play = document.getElementById("play");
  var next = document.getElementById("next");
  var stations = Array.prototype.slice.call(document.querySelectorAll("#stations > li"));
  var at = -1;
  var timer = 0;

  function show(i) {
    stations.forEach(function (li, j) {
      li.classList.toggle("now", j === i);
      if (j === i) {
        li.setAttribute("aria-current", "step");
      } else {
        li.removeAttribute("aria-current");
      }
    });
    at = i;
  }

  function stop() {
    clearInterval(timer);
    timer = 0;
    play.textContent = "Play";
  }

  function step() {
    show((at + 1) % stations.length);
  }

  play.addEventListener("click", function () {
    if (timer) {
      stop();
      return;
    }
    play.textContent = "Pause";
    show(0);
    timer = setInterval(function () {
      step();
      if (at === stations.length - 1) {
        stop();
      }
    }, 2200);
  });
  next.addEventListener("click", function () {
    stop();
    step();
  });
  bar.hidden = false;
})();
