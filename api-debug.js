(function (global) {
  var LOG = "[GalleryApi]";
  var unityGameObject = "GalleryWalletBridge";
  var lastNonce = null;
  var lastNonceWallet = "";
  var lastAuth = null;

  function log() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift(LOG);
    console.log.apply(console, args);
  }

  function warn() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift(LOG);
    console.warn.apply(console, args);
  }

  function getApiBase() {
    var base = global.METAGRAFF_API_BASE_URL || "";
    return String(base).replace(/\/$/, "");
  }

  function healthUrl(base) {
    if (!base) return "";
    if (/\/mock$/i.test(base) || /\/api$/i.test(base)) return base + "/health";
    return base + "/api/health";
  }

  function nonceUrls(base, wallet) {
    var query = "?wallet=" + encodeURIComponent(wallet);
    return [
      base + "/api/api/auth/nonce" + query,
      base + "/api/auth/nonce" + query
    ];
  }

  function connectUrls(base) {
    return [
      base + "/api/api/auth/connect",
      base + "/api/auth/connect"
    ];
  }

  var PILOT_ITEM_ID = "00000000-0000-4000-8000-000000000200";

  function marketplaceUrls(base, documentedPath) {
    return [base + "/api" + documentedPath, base + documentedPath];
  }

  function setSignInLabel(label) {
    var button = document.getElementById("api-run-connect");
    if (button) button.textContent = label || "Sign in";
  }

  function setPanel(text, chipLabel) {
    var node = document.getElementById("api-log");
    if (node) node.textContent = text;
    if (!chipLabel) return;
    if (chipLabel.indexOf("API health") === 0) {
      var chip = document.getElementById("api-chip-label");
      if (chip) chip.textContent = chipLabel;
      return;
    }
    if (chipLabel === "Signed in ✓") setSignInLabel("Signed in");
    else if (chipLabel.indexOf("Sign in") === 0) setSignInLabel("Sign in");
  }

  function notifyPointerDown() {
    if (global.MetaGraffPointer && typeof global.MetaGraffPointer.suppressRelock === "function") {
      global.MetaGraffPointer.suppressRelock(1200);
      if (typeof global.MetaGraffPointer.restoreCursor === "function") {
        global.MetaGraffPointer.restoreCursor();
      }
    }
    if (global.document && typeof global.document.exitPointerLock === "function") {
      global.document.exitPointerLock();
    }
    var instance = global.unityInstance;
    if (!instance || typeof instance.SendMessage !== "function") return;
    instance.SendMessage(unityGameObject, "OnWalletUiPointerDown", "");
  }

  function showPanel() {
    var panel = document.getElementById("api-panel");
    if (panel) panel.hidden = false;
  }

  function parseBody(text) {
    try {
      return JSON.parse(text);
    } catch (err) {
      return text;
    }
  }

  function prettyBody(body) {
    return typeof body === "string" ? body : JSON.stringify(body, null, 2);
  }

  function shouldTryAlternateNoncePath(status) {
    return status === 404;
  }

  function isMissingRoute(body) {
    if (body && typeof body === "object") return false;
    var text = typeof body === "string" ? body : "";
    return /Cannot (GET|POST)/i.test(text) || /<!DOCTYPE|<html/i.test(text) || !text;
  }

  function getJson(url) {
    log("GET", url);
    return fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" }
    }).then(function (res) {
      return res.text().then(function (text) {
        return {
          ok: res.ok,
          status: res.status,
          url: url,
          body: parseBody(text)
        };
      });
    });
  }

  function postJson(url, payload) {
    return requestJson("POST", [url], payload, false);
  }

  function requestJson(method, urls, payload, withAuth) {
    var headers = { Accept: "application/json" };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (withAuth) {
      var token = lastAuth && lastAuth.token;
      if (!token) {
        return Promise.reject(new Error("Sign in first"));
      }
      headers.Authorization = "Bearer " + token;
    }

    function attempt(remaining) {
      var url = remaining[0];
      log(method, url);
      var opts = { method: method, headers: headers };
      if (payload !== undefined) opts.body = JSON.stringify(payload);
      return fetch(url, opts).then(function (res) {
        return res.text().then(function (text) {
          var result = {
            ok: res.ok,
            status: res.status,
            url: url,
            body: parseBody(text)
          };
          if (result.status === 404 && remaining.length > 1 && isMissingRoute(result.body)) {
            log(method + " path 404; trying alternate", remaining[1]);
            return attempt(remaining.slice(1));
          }
          return result;
        });
      });
    }

    return attempt(urls);
  }

  function nonceStillValid(nonce, wallet) {
    if (!nonce || !nonce.message || !wallet) return false;
    if (lastNonceWallet && lastNonceWallet !== wallet) return false;
    if (nonce.message.indexOf(wallet) === -1) return false;
    if (!nonce.expiresAt) return true;
    var expires = Date.parse(nonce.expiresAt);
    if (isNaN(expires)) return false;
    return expires - 5000 > Date.now();
  }

  function previewToken(token) {
    if (!token || typeof token !== "string") return "";
    if (token.length <= 24) return token.slice(0, 8) + "…";
    return token.slice(0, 12) + "…" + token.slice(-6);
  }

  function summarizeAuth(body) {
    if (!body || typeof body !== "object") return prettyBody(body);
    var user = body.user || {};
    return [
      "expiresIn: " + (body.expiresIn == null ? "" : body.expiresIn),
      "user.walletAddress: " + (user.walletAddress || ""),
      "token: " + previewToken(body.token) + " (kept in memory)"
    ].join("\n");
  }

  function errorMessage(err) {
    if (!err) return "Unknown error";
    if (err.code === 4001 || err.code === "4001") return "Sign in cancelled";
    return err.message || err.code ? String(err.message || err.code) : String(err);
  }

  function connectedWallet() {
    return global.MetaGraffWallet && typeof global.MetaGraffWallet.getPublicKey === "function"
      ? global.MetaGraffWallet.getPublicKey()
      : "";
  }

  function runHealthCheck() {
    var base = getApiBase();
    var url = healthUrl(base);
    if (!url) {
      warn("API base URL is missing");
      setPanel("API base URL is missing", "API health ✗");
      return Promise.resolve();
    }

    setPanel("GET " + url + " …", "API health …");

    return getJson(url).then(function (result) {
      var summary = "HTTP " + result.status + " " + result.url + "\n" + prettyBody(result.body);
      if (!result.ok) {
        warn("Health failed", result.status, result.body);
        setPanel(summary, "API health ✗");
        return result.body;
      }
      log("Health result", result.body);
      setPanel(summary, "API health ✓");
      return fetchPurchaseSetup(summary);
    }).catch(function (err) {
      var message = err && err.message ? err.message : String(err);
      warn("Health request failed", message);
      setPanel("Health request failed: " + message, "API health ✗");
    });
  }

  function fetchNonce(wallet) {
    var pubkey = wallet || connectedWallet();
    var base = getApiBase();
    showPanel();
    log("Get nonce clicked", pubkey || "(no wallet connected)");

    if (!base) {
      warn("API base URL is missing");
      setPanel("API base URL is missing", "Nonce ✗");
      return Promise.resolve();
    }

    if (!pubkey) {
      warn("Connect a wallet before requesting a nonce");
      setPanel(
        "Connect Phantom or Solflare first, then Get nonce.\nThe nonce call needs ?wallet=<pubkey>.",
        "Nonce ✗"
      );
      return Promise.resolve();
    }

    var urls = nonceUrls(base, pubkey);
    setPanel("GET " + urls[0] + " …", "Nonce …");

    function handleResult(result, remaining) {
      if (shouldTryAlternateNoncePath(result.status) && remaining.length) {
        var next = remaining[0];
        log("Nonce path 404; trying alternate", next);
        setPanel("GET " + next + " …", "Nonce …");
        return getJson(next).then(function (retry) {
          return handleResult(retry, remaining.slice(1));
        });
      }

      var summary = "HTTP " + result.status + " " + result.url + "\n" + prettyBody(result.body);
      if (!result.ok) {
        lastNonce = null;
        lastNonceWallet = "";
        warn("Nonce failed", result.status, result.body);
        setPanel(summary, "Nonce ✗");
        return result.body;
      }

      lastNonce = result.body && typeof result.body === "object" ? result.body : null;
      lastNonceWallet = lastNonce && lastNonce.message ? pubkey : "";
      log("Nonce result", result.body);
      setPanel(summary, "Nonce ✓");
      return result.body;
    }

    return getJson(urls[0]).then(function (result) {
      return handleResult(result, urls.slice(1));
    }).catch(function (err) {
      lastNonce = null;
      lastNonceWallet = "";
      var message = err && err.message ? err.message : String(err);
      warn("Nonce request failed", message);
      setPanel("Nonce request failed: " + message, "Nonce ✗");
    });
  }

  function postConnect(wallet, message, signature) {
    var base = getApiBase();
    var urls = connectUrls(base);
    var payload = {
      wallet: wallet,
      message: message,
      signature: signature
    };
    setPanel("POST " + urls[0] + " …", "Sign in …");

    function handleResult(result, remaining) {
      if (shouldTryAlternateNoncePath(result.status) && remaining.length) {
        var next = remaining[0];
        log("Connect path 404; trying alternate", next);
        setPanel("POST " + next + " …", "Sign in …");
        return postJson(next, payload).then(function (retry) {
          return handleResult(retry, remaining.slice(1));
        });
      }

      if (!result.ok) {
        lastAuth = null;
        warn("Connect failed", result.status, result.body);
        setPanel(
          "HTTP " + result.status + " " + result.url + "\n" + prettyBody(result.body),
          "Sign in ✗"
        );
        return result.body;
      }

      lastAuth = result.body && typeof result.body === "object" ? result.body : null;
      log("Connect result", {
        expiresIn: lastAuth && lastAuth.expiresIn,
        user: lastAuth && lastAuth.user,
        token: previewToken(lastAuth && lastAuth.token)
      });
      setPanel(
        "HTTP " + result.status + " " + result.url + "\n" + summarizeAuth(lastAuth),
        "Signed in ✓"
      );
      return lastAuth;
    }

    return postJson(urls[0], payload).then(function (result) {
      return handleResult(result, urls.slice(1));
    });
  }

  function connectWithWallet() {
    var pubkey = connectedWallet();
    var walletName = global.MetaGraffWallet && typeof global.MetaGraffWallet.getWalletName === "function"
      ? global.MetaGraffWallet.getWalletName()
      : "";
    showPanel();
    notifyPointerDown();
    log("Sign in clicked", pubkey || "(no wallet connected)");

    if (!getApiBase()) {
      warn("API base URL is missing");
      setPanel("API base URL is missing", "Sign in ✗");
      return Promise.resolve();
    }

    if (!pubkey) {
      warn("Connect a wallet before signing in");
      setPanel(
        "Connect Phantom or Solflare first, then Sign in.\nThe connect call needs wallet + signed nonce message.",
        "Sign in ✗"
      );
      return Promise.resolve();
    }

    if (!global.MetaGraffWallet || typeof global.MetaGraffWallet.signMessage !== "function") {
      warn("Wallet bridge cannot signMessage");
      setPanel("Wallet bridge cannot signMessage. Hard-refresh the page.", "Sign in ✗");
      return Promise.resolve();
    }

    function signAndPost(nonceBody) {
      if (!nonceBody || !nonceBody.message) {
        warn("No nonce message to sign");
        setPanel("Get nonce first, or wait for a nonce JSON with a message field.", "Sign in ✗");
        return null;
      }

      setPanel(
        "Approve the sign-in message in " + (walletName || "your wallet") + " …",
        "Sign in …"
      );

      return global.MetaGraffWallet.signMessage(nonceBody.message).then(function (signature) {
        log("Message signed", previewToken(signature));
        return postConnect(pubkey, nonceBody.message, signature).then(function (body) {
          lastNonce = null;
          lastNonceWallet = "";
          return body;
        });
      });
    }

    var noncePromise = nonceStillValid(lastNonce, pubkey)
      ? Promise.resolve(lastNonce)
      : fetchNonce(pubkey);

    return noncePromise.then(function (nonceBody) {
      return signAndPost(nonceBody);
    }).catch(function (err) {
      lastAuth = null;
      var message = errorMessage(err);
      warn("Sign in failed", message);
      setPanel("Sign in failed: " + message, "Sign in ✗");
    });
  }

  function clearAuth() {
    lastAuth = null;
    lastNonce = null;
    lastNonceWallet = "";
    setSignInLabel("Sign in");
  }

  function summarizePurchaseSetup(configBody, exhBody) {
    var mode = configBody && configBody.settlementMode ? configBody.settlementMode : "?";
    var cluster = configBody && configBody.rpcCluster ? configBody.rpcCluster : "";
    var list = exhBody && exhBody.exhibitions ? exhBody.exhibitions : [];
    var lines = [
      "settlementMode: " + mode + "  rpcCluster: " + cluster,
      "prod exhibitions: " + list.length
    ];
    if (mode === "mock") {
      lines.push("No real SOL will be spent (mock settlement).");
    } else {
      lines.push("Solana settlement needs a signed payment tx. Devnet signing is not wired yet.");
    }
    if (!list.length) {
      lines.push("Prod catalog is empty. Add to cart / Purchase will fail until Werner seeds an open exhibition.");
    }
    return lines.join("\n");
  }

  function fetchPurchaseSetup(healthSummary) {
    var base = getApiBase();
    if (!base) return Promise.resolve();

    return requestJson("GET", marketplaceUrls(base, "/api/purchase/config"), undefined, false)
      .then(function (configResult) {
        return requestJson("GET", marketplaceUrls(base, "/api/exhibitions"), undefined, false)
          .then(function (exhResult) {
            var setup = summarizePurchaseSetup(
              configResult.ok ? configResult.body : { settlementMode: "error " + configResult.status },
              exhResult.ok ? exhResult.body : { exhibitions: [] }
            );
            var prefix = healthSummary ? healthSummary + "\n\n" : "";
            setPanel(prefix + setup);
            log("Purchase setup", configResult.body, exhResult.body);
            return {
              config: configResult.body,
              exhibitions: exhResult.body
            };
          });
      })
      .catch(function (err) {
        warn("Purchase setup failed", err && err.message ? err.message : err);
      });
  }

  function requireSignedIn() {
    if (lastAuth && lastAuth.token) return true;
    warn("Sign in before cart/purchase");
    setPanel("Sign in first (Connect wallet → Sign in), then Add to cart / Purchase cart.");
    return false;
  }

  function getCart() {
    var base = getApiBase();
    showPanel();
    notifyPointerDown();
    if (!requireSignedIn()) return Promise.resolve();
    setPanel("GET cart …");
    return requestJson("GET", marketplaceUrls(base, "/api/cart"), undefined, true)
      .then(function (result) {
        var summary = "HTTP " + result.status + " " + result.url + "\n" + prettyBody(result.body);
        setPanel(summary);
        if (!result.ok) warn("Get cart failed", result.status, result.body);
        else log("Cart", result.body);
        return result.body;
      })
      .catch(function (err) {
        var message = err && err.message ? err.message : String(err);
        warn("Get cart failed", message);
        setPanel("Get cart failed: " + message);
      });
  }

  function addToCart(itemId) {
    var base = getApiBase();
    var id = itemId || PILOT_ITEM_ID;
    showPanel();
    notifyPointerDown();
    if (!requireSignedIn()) return Promise.resolve();
    setPanel("POST cart/add itemId=" + id + " …");
    return requestJson("POST", marketplaceUrls(base, "/api/cart/add"), { itemId: id }, true)
      .then(function (result) {
        var summary = "HTTP " + result.status + " " + result.url + "\n" + prettyBody(result.body);
        setPanel(summary);
        if (!result.ok) warn("Add to cart failed", result.status, result.body);
        else log("Add to cart", result.body);
        return result;
      })
      .catch(function (err) {
        var message = err && err.message ? err.message : String(err);
        warn("Add to cart failed", message);
        setPanel("Add to cart failed: " + message);
      });
  }

  function purchaseCart() {
    var base = getApiBase();
    showPanel();
    notifyPointerDown();
    if (!requireSignedIn()) return Promise.resolve();
    setPanel("POST purchase/cart …");
    return requestJson("POST", marketplaceUrls(base, "/api/purchase/cart"), {}, true)
      .then(function (result) {
        var summary = "HTTP " + result.status + " " + result.url + "\n" + prettyBody(result.body);
        setPanel(summary);
        if (!result.ok) warn("Purchase cart failed", result.status, result.body);
        else log("Purchase cart", result.body);
        return result;
      })
      .catch(function (err) {
        var message = err && err.message ? err.message : String(err);
        warn("Purchase cart failed", message);
        setPanel("Purchase cart failed: " + message);
      });
  }

  function bindOverlay() {
    var root = document.getElementById("api-overlay");
    if (!root) return;

    root.addEventListener("pointerdown", function (event) {
      event.stopPropagation();
      notifyPointerDown();
    });

    var chip = document.getElementById("api-chip");
    var panel = document.getElementById("api-panel");
    if (chip && panel) {
      chip.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        panel.hidden = !panel.hidden;
      });
    }

    var healthButton = document.getElementById("api-run-health");
    if (healthButton) {
      healthButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        runHealthCheck();
      });
    }

    var nonceButton = document.getElementById("api-run-nonce");
    if (nonceButton) {
      nonceButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        fetchNonce();
      });
    }

    var connectButton = document.getElementById("api-run-connect");
    if (connectButton) {
      connectButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        connectWithWallet();
      });
    }

    var configButton = document.getElementById("api-run-config");
    if (configButton) {
      configButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        fetchPurchaseSetup();
      });
    }

    var cartGetButton = document.getElementById("api-run-cart-get");
    if (cartGetButton) {
      cartGetButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        getCart();
      });
    }

    var cartAddButton = document.getElementById("api-run-cart");
    if (cartAddButton) {
      cartAddButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        addToCart();
      });
    }

    var purchaseButton = document.getElementById("api-run-purchase");
    if (purchaseButton) {
      purchaseButton.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        purchaseCart();
      });
    }

    runHealthCheck();
  }

  global.MetaGraffApi = {
    runHealthCheck: runHealthCheck,
    fetchNonce: fetchNonce,
    connectWithWallet: connectWithWallet,
    fetchPurchaseSetup: fetchPurchaseSetup,
    getCart: getCart,
    addToCart: addToCart,
    purchaseCart: purchaseCart,
    clearAuth: clearAuth,
    getLastNonce: function () {
      return lastNonce;
    },
    getAuthToken: function () {
      return lastAuth && lastAuth.token ? lastAuth.token : "";
    },
    getLastAuth: function () {
      return lastAuth;
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindOverlay);
  } else {
    bindOverlay();
  }
})(window);
