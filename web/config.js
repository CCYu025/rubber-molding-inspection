(function () {
  var TEST_URL = "https://script.google.com/macros/s/AKfycbyvK5NpUS3Si5yTkhx4zrgneBZyNwIMoqqPvkLj9t-MRUTtsvFnsXuwvpfiaEHUndOPwA/exec";
  var PROD_URL = "https://script.google.com/macros/s/AKfycbzPVthvSMato1hIq2MRTwa8i8dbWJIBqCX4JQUzI-iBuxskGLc02S93I5Bb-kw-7yJM/exec";
  var TEST_VIEWER_URL = "https://script.google.com/macros/s/AKfycbxJexG_3hINcnJVvjJqygsFMU-yaJQ10HAGNmFwx7obpNOgwt9iSyk0atXncC1hOJpESw/exec";
  var PROD_VIEWER_URL = "https://script.google.com/macros/s/AKfycbwbMiJ5Sc3xO4k79D0bq6_CaSoHpOQUd8jTf01lSLNMkNWwtxy8rCjpYF7MLbtgKlh3tg/exec";
  var host = (typeof location !== "undefined" && location.hostname) || "";
  var isLocal = host === "127.0.0.1" || host === "localhost";
  window.APP_CONFIG = {
    apiUrl: isLocal ? TEST_URL : PROD_URL,
    viewerUrl: isLocal ? TEST_VIEWER_URL : PROD_VIEWER_URL,
    requestTimeoutMs: 15000
  };
})();
