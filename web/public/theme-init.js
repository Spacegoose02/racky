// Applies the saved theme before the page paints (a file, not an inline script, so the CSP can forbid inline scripts).
try{var t=localStorage.getItem("racky.theme");if(t&&t!=="system")document.documentElement.setAttribute("data-theme",t)}catch(e){}
