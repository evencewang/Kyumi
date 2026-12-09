// This key is the browser-local appearance contract shared with AppearanceProvider.
// Run before the app module so direct links use the saved theme on their first paint.
(function () {
  var key = 'kyumi:appearance:v1'
  var appearance = 'light'

  try {
    var saved = window.localStorage.getItem(key)
    if (saved === 'light' || saved === 'dark') {
      appearance = saved
    } else {
      window.localStorage.setItem(key, appearance)
    }
  } catch (_error) {
    // Restricted storage still gets a usable in-memory Light session.
  }

  var root = document.documentElement
  root.classList.remove('light', 'dark', 'system')
  root.classList.add(appearance)
  root.style.colorScheme = appearance
})()
