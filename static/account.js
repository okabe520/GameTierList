const settings = document.querySelector("#profile-settings");
settings.addEventListener("change", event => {
    if (["public", "nickname"].includes(event.target.name)) settings.requestSubmit();
});
