"use strict";

// ---------- Constants ----------

// Address of the geocoding service (city name to coordinates)
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
// Address of the forecast service (coordinates to weather)
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

// Cached forecasts live for 30 minutes
const CACHE_MAX_AGE_MS = 30 * 60 * 1000;
// Prefix of the localStorage key of a cached forecast
const CACHE_PREFIX = "weather-cache:";
// localStorage key of the chosen temperature unit
const UNIT_KEY = "weather-unit";
// localStorage key of the recent cities
const HISTORY_KEY = "weather-history";
// Number of recent cities to keep
const HISTORY_LIMIT = 5;

// Single place where weather codes are mapped to a Persian label and a symbol
const WEATHER_GROUPS = [
  { codes: [0], label: "صاف", icon: "☀️" },
  { codes: [1, 2], label: "کمی ابری", icon: "🌤️" },
  { codes: [3], label: "ابری", icon: "☁️" },
  { codes: [45, 48], label: "مه", icon: "🌫️" },
  { codes: [51, 53, 55, 56, 57], label: "نم‌نم باران", icon: "🌦️" },
  { codes: [61, 63, 65, 66, 67], label: "باران", icon: "🌧️" },
  { codes: [71, 73, 75, 77], label: "برف", icon: "❄️" },
  { codes: [80, 81, 82], label: "رگبار باران", icon: "☔" },
  { codes: [85, 86], label: "رگبار برف", icon: "🌨️" },
  { codes: [95, 96, 99], label: "رعد و برق", icon: "⛈️" }
];
// Used for any code that is not in the table
const UNKNOWN_WEATHER = { label: "نامشخص", icon: "❔" };

// ---------- Page elements ----------

const searchForm = document.getElementById("search-form");
const cityInput = document.getElementById("city-input");
const searchButton = document.getElementById("search-button");
const historySection = document.getElementById("history");
const historyList = document.getElementById("history-list");
const messageBox = document.getElementById("message");
const choicesSection = document.getElementById("choices");
const choicesList = document.getElementById("choices-list");
const weatherSection = document.getElementById("weather");
const unitToggle = document.getElementById("unit-toggle");
const dataNote = document.getElementById("data-note");
const currentCard = document.getElementById("current-card");
const currentPlace = document.getElementById("current-place");
const currentIcon = document.getElementById("current-icon");
const currentTemp = document.getElementById("current-temp");
const currentDescription = document.getElementById("current-description");
const currentApparent = document.getElementById("current-apparent");
const currentHumidity = document.getElementById("current-humidity");
const currentWind = document.getElementById("current-wind");
const forecastList = document.getElementById("forecast-list");

// ---------- State ----------

const state = {
  loading: false,
  unit: "C",
  // The weather currently on screen: { city, data, fetchedAt, source }
  view: null
};

// ---------- Weather code mapping ----------

// Returns the label and symbol of a weather code (or the unknown fallback)
function getWeatherInfo(code) {
  const group = WEATHER_GROUPS.find((item) => item.codes.includes(code));
  return group || UNKNOWN_WEATHER;
}

// ---------- Formatting helpers ----------

// Formats a number with Persian digits and at most one decimal
function formatNumber(value) {
  return value.toLocaleString("fa-IR", { maximumFractionDigits: 1 });
}

// Converts a Celsius value to the unit chosen by the user and formats it with its unit
function formatTemperature(celsius) {
  if (typeof celsius !== "number") {
    return "—";
  }
  if (state.unit === "F") {
    return formatNumber((celsius * 9) / 5 + 32) + "°F";
  }
  return formatNumber(celsius) + "°C";
}

// Returns the Persian weekday name of a date like 2026-11-12
function getWeekdayName(dateString) {
  // timeZone UTC keeps the day the same for every visitor
  return new Date(dateString).toLocaleDateString("fa-IR", { weekday: "long", timeZone: "UTC" });
}

// Describes how long ago a timestamp was, in Persian
function describeAge(timestamp) {
  const minutes = Math.floor((Date.now() - timestamp) / 60000);
  if (minutes < 1) {
    return "کمتر از یک دقیقه پیش";
  }
  if (minutes < 60) {
    return formatNumber(minutes) + " دقیقه پیش";
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return formatNumber(hours) + " ساعت پیش";
  }
  return formatNumber(Math.floor(hours / 24)) + " روز پیش";
}

// Builds a DOM element with an optional class and text
function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

// Builds the display name of a city, e.g. "Tabriz, East Azerbaijan, Iran"
function describeCity(city) {
  return [city.name, city.admin1, city.country].filter(Boolean).join("، ");
}

// ---------- Messages ----------

// Shows a message in the message area; type is "error" or "info"
function showMessage(text, type) {
  messageBox.textContent = text;
  messageBox.className = "message message-" + type;
  messageBox.hidden = false;
}

// Hides the message area
function clearMessage() {
  messageBox.hidden = true;
  messageBox.textContent = "";
}

// ---------- Loading state ----------

// Disables or enables the search button and the city buttons while a request runs
function setLoading(isLoading) {
  state.loading = isLoading;
  searchButton.disabled = isLoading;
  searchButton.textContent = isLoading ? "در حال دریافت..." : "جستجو";
  document.querySelectorAll(".city-button").forEach((button) => {
    button.disabled = isLoading;
  });
}

// Runs an async task with the loading state on, ignoring it if another task is running
async function runWithLoading(task) {
  if (state.loading) {
    return;
  }
  setLoading(true);
  try {
    await task();
  } finally {
    setLoading(false);
  }
}

// ---------- localStorage helpers ----------

// Reads and parses a JSON value from localStorage, returns null on any problem
function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch (error) {
    return null;
  }
}

// Writes a JSON value to localStorage and ignores storage errors (e.g. full storage)
function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Nothing to do: the page works without storage
  }
}

// Builds the cache key from the coordinates, not from the typed text
function getCacheKey(city) {
  return CACHE_PREFIX + city.latitude.toFixed(2) + "," + city.longitude.toFixed(2);
}

// Returns the cached entry { data, time } of a city or null
function readCache(city) {
  const entry = readStorage(getCacheKey(city));
  if (entry && entry.data && typeof entry.time === "number") {
    return entry;
  }
  return null;
}

// Saves a forecast response together with the time it was received
function writeCache(city, data) {
  writeStorage(getCacheKey(city), { data: data, time: Date.now() });
}

// Tells whether a cached entry is younger than 30 minutes
function isFresh(entry) {
  const age = Date.now() - entry.time;
  return age >= 0 && age < CACHE_MAX_AGE_MS;
}

// ---------- Recent cities ----------

// Returns the list of recent cities from localStorage
function readHistory() {
  const list = readStorage(HISTORY_KEY);
  return Array.isArray(list) ? list : [];
}

// Puts a city at the start of the recent list (no duplicates, at most five)
function addToHistory(city) {
  const item = {
    name: city.name,
    admin1: city.admin1,
    country: city.country,
    latitude: city.latitude,
    longitude: city.longitude
  };
  const others = readHistory().filter((saved) => {
    return !(saved.latitude === item.latitude && saved.longitude === item.longitude);
  });
  writeStorage(HISTORY_KEY, [item].concat(others).slice(0, HISTORY_LIMIT));
  renderHistory();
}

// Draws the recent cities as buttons under the form
function renderHistory() {
  const cities = readHistory();
  historyList.replaceChildren();
  cities.forEach((city) => {
    const button = createElement("button", "city-button", city.name);
    button.type = "button";
    button.title = describeCity(city);
    button.disabled = state.loading;
    // A click shows the weather directly, without the geocoding request
    button.addEventListener("click", () => runWithLoading(() => loadWeather(city)));
    historyList.appendChild(button);
  });
  historySection.hidden = cities.length === 0;
}

// ---------- Network ----------

// Searches a city name and returns the list of results (empty list if none)
async function searchCities(name) {
  const url = `${GEOCODING_URL}?name=${encodeURIComponent(name)}&count=5&language=fa`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error("Geocoding request failed: " + response.status);
  }
  const data = await response.json();
  // When nothing is found the service answers 200 without the results field
  return Array.isArray(data.results) ? data.results : [];
}

// Requests the current weather and the seven-day forecast of a city
async function fetchForecast(city) {
  const url = `${FORECAST_URL}?latitude=${city.latitude}&longitude=${city.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=7`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error("Forecast request failed: " + response.status);
  }
  const data = await response.json();
  if (!data.current || !data.daily || !Array.isArray(data.daily.time)) {
    throw new Error("Unexpected forecast response");
  }
  return data;
}

// ---------- Loading the weather of a city ----------

// Shows the weather of a city using the cache when possible
async function loadWeather(city) {
  clearMessage();
  choicesSection.hidden = true;

  const cached = readCache(city);

  // Fresh cache: no new request is needed
  if (cached && isFresh(cached)) {
    showWeather(city, cached.data, cached.time, "cache");
    addToHistory(city);
    return;
  }

  try {
    const data = await fetchForecast(city);
    // The new response replaces the old cached one
    writeCache(city, data);
    showWeather(city, data, Date.now(), "fresh");
    addToHistory(city);
  } catch (error) {
    if (cached) {
      // Network problem: show the older data and label it
      showWeather(city, cached.data, cached.time, "stale");
      addToHistory(city);
      showMessage("دریافت اطلاعات جدید ممکن نشد. لطفاً اتصال اینترنت را بررسی کنید.", "error");
    } else {
      weatherSection.hidden = true;
      showMessage("دریافت اطلاعات هوا ممکن نشد. لطفاً اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", "error");
    }
  }
}

// ---------- Rendering ----------

// Saves the weather on screen in the state and draws it
function showWeather(city, data, fetchedAt, source) {
  state.view = { city: city, data: data, fetchedAt: fetchedAt, source: source };
  renderWeather();
}

// Draws the data note, the current card and the forecast cards from the state
function renderWeather() {
  if (!state.view) {
    return;
  }
  renderDataNote();
  renderCurrent();
  renderForecast();
  weatherSection.hidden = false;
}

// Shows whether the data came from the cache or is old
function renderDataNote() {
  const { source, fetchedAt } = state.view;
  dataNote.replaceChildren();
  dataNote.classList.toggle("is-stale", source === "stale");

  if (source === "cache") {
    dataNote.textContent = "این داده از حافظه‌ی موقت آمده و " + describeAge(fetchedAt) + " گرفته شده است.";
    dataNote.hidden = false;
  } else if (source === "stale") {
    dataNote.appendChild(createElement("span", "stale-badge", "داده‌ی قدیمی"));
    dataNote.appendChild(document.createTextNode("این داده از حافظه‌ی موقت آمده و " + describeAge(fetchedAt) + " گرفته شده است."));
    dataNote.hidden = false;
  } else {
    dataNote.hidden = true;
  }
}

// Fills the big current weather card
function renderCurrent() {
  const { city, data } = state.view;
  const current = data.current;
  const units = data.current_units || {};
  const info = getWeatherInfo(current.weather_code);

  // Day or night look is a single class on the card
  currentCard.classList.toggle("night", current.is_day === 0);

  currentPlace.textContent = [city.name, city.country].filter(Boolean).join("، ");
  currentIcon.textContent = info.icon;
  currentTemp.textContent = formatTemperature(current.temperature_2m);
  currentDescription.textContent = info.label;
  currentApparent.textContent = formatTemperature(current.apparent_temperature);
  currentHumidity.textContent = formatNumber(current.relative_humidity_2m) + (units.relative_humidity_2m || "%");

  const windUnit = units.wind_speed_10m === "km/h" ? "کیلومتر بر ساعت" : units.wind_speed_10m || "";
  currentWind.textContent = formatNumber(current.wind_speed_10m) + " " + windUnit;
}

// Draws one card for each forecast day
function renderForecast() {
  const daily = state.view.data.daily;
  forecastList.replaceChildren();

  daily.time.forEach((date, index) => {
    const info = getWeatherInfo(daily.weather_code[index]);
    const rain = daily.precipitation_probability_max[index];

    const card = createElement("article", "forecast-card");
    card.appendChild(createElement("div", "forecast-day", index === 0 ? "امروز" : getWeekdayName(date)));
    card.appendChild(createElement("div", "forecast-icon", info.icon));
    card.appendChild(createElement("div", "forecast-label", info.label));

    const max = createElement("div", "forecast-max");
    max.appendChild(createElement("span", "num", formatTemperature(daily.temperature_2m_max[index])));
    card.appendChild(max);

    const min = createElement("div", "forecast-min");
    min.appendChild(createElement("span", "num", formatTemperature(daily.temperature_2m_min[index])));
    card.appendChild(min);

    const rainText = typeof rain === "number" ? formatNumber(rain) + "٪" : "—";
    card.appendChild(createElement("div", "forecast-rain", "بارش: " + rainText));

    forecastList.appendChild(card);
  });
}

// Shows the list of cities so the user can pick one
function renderChoices(cities) {
  choicesList.replaceChildren();
  cities.forEach((city) => {
    const item = createElement("li");
    const button = createElement("button", "city-button", describeCity(city));
    button.type = "button";
    button.addEventListener("click", () => runWithLoading(() => loadWeather(city)));
    item.appendChild(button);
    choicesList.appendChild(item);
  });
  choicesSection.hidden = false;
}

// ---------- Event handlers ----------

// Handles the search form: validates the input and looks the city up
async function handleSearch(event) {
  // Stop the browser from reloading the page
  event.preventDefault();

  const name = cityInput.value.trim();
  if (!name) {
    showMessage("لطفاً نام یک شهر را وارد کنید.", "error");
    return;
  }

  await runWithLoading(async () => {
    clearMessage();
    choicesSection.hidden = true;

    let cities;
    try {
      cities = await searchCities(name);
    } catch (error) {
      showMessage("جستجوی شهر انجام نشد. لطفاً اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.", "error");
      return;
    }

    if (cities.length === 0) {
      weatherSection.hidden = true;
      showMessage("شهری با این نام پیدا نشد.", "error");
    } else if (cities.length === 1) {
      await loadWeather(cities[0]);
    } else {
      renderChoices(cities);
    }
  });
}

// Switches between Celsius and Fahrenheit without any new request
function handleUnitToggle() {
  state.unit = state.unit === "C" ? "F" : "C";
  writeStorage(UNIT_KEY, state.unit);
  updateUnitButton();
  renderWeather();
}

// Updates the text of the unit button to match the chosen unit
function updateUnitButton() {
  const isFahrenheit = state.unit === "F";
  unitToggle.textContent = isFahrenheit ? "نمایش به سلسیوس (°C)" : "نمایش به فارنهایت (°F)";
  unitToggle.setAttribute("aria-pressed", String(isFahrenheit));
}

// ---------- Start ----------

// Restores the saved settings and connects the events
function init() {
  state.unit = readStorage(UNIT_KEY) === "F" ? "F" : "C";
  updateUnitButton();
  renderHistory();
  searchForm.addEventListener("submit", handleSearch);
  unitToggle.addEventListener("click", handleUnitToggle);
}

init();
