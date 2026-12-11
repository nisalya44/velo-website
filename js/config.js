/* Where the online downloader's server lives.
   - Website and server on the same address (start-windows.bat, Docker, Render serving everything): leave it empty.
   - Website on GitHub Pages and server on Render (or another host): put the server's address here, e.g.
       window.VELO_API = "https://velo-downloader.onrender.com";
     and make sure ALLOWED_ORIGINS on the server includes the website's address. */
window.VELO_API = "";
