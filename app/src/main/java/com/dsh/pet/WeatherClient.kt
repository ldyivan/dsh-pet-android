package com.dsh.pet

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 天气与环境：**全应用唯一的数据源**。
 *
 * 为什么只有一份：此前设置页（原生）走 uapis.cn、气泡查询（JS /environment）走另一条
 * 链路，同一个城市两处显示的温度/描述对不上，开关也不统一（设置页关了、长按菜单照查）。
 * 现在两边都经这里取数，JS 侧 /environment 调 [weatherQueryJson] 拿同一份结果。
 *
 * 链路（与上游 host 的 /environment 完全一致）：
 *  ① 首选 uapis.cn：一次请求同时拿城市 + 当前天气（免 key，按客户端 IP 定位；传 city 则按城市查）；
 *  ② 回落 Open-Meteo：地名搜索 → current 段（温度/体感/湿度/风速/WMO 码），
 *     城市留空时先按出口 IP 定位城市名。
 *
 * 配置（ui-settings.json 的 flags，设置页与气泡共用同一份）：
 *  - weatherEnabled：总开关，默认关。**关闭时任何入口都不查**；
 *  - weatherCity：城市覆盖，留空 = 按 IP 自动判断。
 */
object WeatherClient {
    private const val UAPI_URL = "https://uapis.cn/api/v1/misc/weather?extended=true"
    private const val GEOCODE_URL =
        "https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name="
    private const val FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
    private const val CURRENT_FIELDS =
        "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code"

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()
    private val pool = Executors.newFixedThreadPool(2)

    /** UAPI 图标编号（和风那套 100–999）→ WMO 码；表外一律按「阴」。 */
    private fun wmoOf(icon: Int?): Int = when (icon) {
        null -> 3
        100, 150 -> 0
        101, 102 -> 1
        103 -> 2
        104 -> 3
        300 -> 80
        301 -> 81
        302, 303 -> 95
        304 -> 96
        305, 309, 399 -> 61
        306, 314 -> 63
        307, 308, 310, 311, 312, 315, 316, 317, 318 -> 65
        313 -> 66
        400, 408, 499, 404, 405, 406 -> 71
        401, 409 -> 73
        402, 403, 410 -> 75
        407 -> 85
        500, 501, 509, 514, 515, 502, 511, 512, 513, 503, 504, 507, 508 -> 45
        else -> 3
    }

    /** WMO 天气码 → 中文短语（与 JS 侧 wmo-code.ts 同一张表） */
    private fun wmoText(code: Int): String = when (code) {
        0 -> "晴"
        1 -> "晴间多云"
        2 -> "多云"
        3 -> "阴"
        45 -> "雾"
        48 -> "雾凇"
        in 51..57 -> "毛毛雨"
        in 61..67 -> "雨"
        in 71..77 -> "雪"
        in 80..82 -> "阵雨"
        in 85..86 -> "阵雪"
        95 -> "雷阵雨"
        96, 99 -> "雷阵雨伴冰雹"
        else -> "未知天气"
    }

    /** 图标字符（只用 BMP 符号：Kotlin 不支持 5 位 \u 转义） */
    private fun iconOf(code: Int): String = when (code) {
        0 -> "\u2600"          // ☀
        1, 2 -> "\u26C5"        // ⛅
        3, 45, 48 -> "\u2601"    // ☁
        in 51..57 -> "\u2602"    // ☂
        in 61..67 -> "\u2614"    // ☔
        in 71..77, 85, 86 -> "\u2744" // ❄
        in 80..82 -> "\u26C6"    // ⛆
        95, 96, 99 -> "\u26C8"    // ⛈
        else -> "\u2601"
    }

    /** 风速文本（如「3级」「3-4级」）→ km/h 中值；与 JS 侧 uapiKphOf 同一张换算表。 */
    private val WIND_KPH_BY_LEVEL = doubleArrayOf(
        0.5, 3.0, 8.5, 15.5, 24.5, 34.5, 44.5, 55.5, 68.0, 81.0, 94.0, 108.0, 118.0,
    )
    private val WIND_LEVEL_BY_NAME = mapOf(
        "无风" to 0, "软风" to 1, "轻风" to 2, "微风" to 3, "和风" to 4, "清风" to 5,
        "强风" to 6, "疾风" to 7, "大风" to 8, "烈风" to 9, "狂风" to 10, "暴风" to 11, "飓风" to 12,
    )

    private fun kphOf(raw: String?): Double {
        val text = (raw ?: "").trim()
        if (text.isEmpty()) return 0.0
        WIND_LEVEL_BY_NAME[text]?.let { return WIND_KPH_BY_LEVEL[it.coerceIn(0, 12)] }
        Regex("(\\d+)\\s*[-~～至到]\\s*(\\d+)").find(text)?.let { m ->
            val a = WIND_KPH_BY_LEVEL[(m.groupValues[1].toIntOrNull() ?: 0).coerceIn(0, 12)]
            val b = WIND_KPH_BY_LEVEL[(m.groupValues[2].toIntOrNull() ?: 0).coerceIn(0, 12)]
            return (a + b) / 2.0
        }
        Regex("(\\d+)").find(text)?.let { m ->
            return WIND_KPH_BY_LEVEL[(m.groupValues[1].toIntOrNull() ?: 0).coerceIn(0, 12)]
        }
        return 0.0
    }

    /** 观测时刻：报文里带 HH:mm 就取它，否则用此刻的本地时分。 */
    private fun observedAtOf(raw: String?): String {
        val text = raw ?: ""
        Regex("(\\d{1,2}):(\\d{2})").find(text)?.let { m ->
            val h = m.groupValues[1].toIntOrNull() ?: 0
            return String.format("%02d:%s", h, m.groupValues[2])
        }
        val now = java.util.Calendar.getInstance()
        return String.format("%02d:%02d", now.get(java.util.Calendar.HOUR_OF_DAY), now.get(java.util.Calendar.MINUTE))
    }

    /** 结果：ok=true 时各字段有效；weather 为与 JS 侧 WeatherSnapshot 同形的 JSON。 */
    data class Result(
        val ok: Boolean,
        val city: String = "",
        val tempText: String = "",
        val desc: String = "",
        val icon: String = "",
        val reason: String = "",
        /** 与 JS 侧 WeatherSnapshot 同形：city/summary/temperatureC/apparentC/humidityPercent/windKph/code/observedAt */
        val weather: JSONObject? = null,
        /** 省 / 州（uapis 才给；没有就是空串） */
        val region: String = "",
    ) {
        fun line(): String = if (!ok) reason else "$city · $tempText $desc"
    }

    /** 一次地名搜索：取第一条结果的坐标与中文名。 */
    private fun searchPlace(name: String): Triple<String, Double, Double>? {
        val o = JSONObject(get(GEOCODE_URL + java.net.URLEncoder.encode(name, "UTF-8")))
        val results = o.optJSONArray("results") ?: return null
        if (results.length() == 0) return null
        val g = results.getJSONObject(0)
        val lat = g.optDouble("latitude", Double.NaN)
        val lon = g.optDouble("longitude", Double.NaN)
        if (lat.isNaN() || lon.isNaN()) return null
        val city = g.optString("name", "").ifBlank { name }
        return Triple(city, lat, lon)
    }

    /** 同一个城市的另一种写法：带「市/县/区/旗」去后缀，不带则补「市」；去后缀不足两字不试。 */
    private fun alternateCityName(city: String): String? {
        val bare = city.replace(Regex("[市县区旗]$"), "")
        if (bare != city) return if (bare.length >= 2) bare else null
        return city + "市"
    }

    /** ① uapis.cn 首选：一次请求同时拿城市与天气。必填缺一即判失败（→ 回落）。 */
    private fun fetchUapi(city: String): Result? {
        val url = if (city.isEmpty()) UAPI_URL
        else UAPI_URL + "&city=" + java.net.URLEncoder.encode(city, "UTF-8")
        val o = JSONObject(get(url))
        val name = o.optString("city", "").trim()
        val summary = o.optString("weather", "").trim()
        val temp = o.optDouble("temperature", Double.NaN)
        val humidity = o.optDouble("humidity", Double.NaN)
        if (name.isEmpty() || summary.isEmpty() || temp.isNaN() || humidity.isNaN()) return null
        val iconCode = wmoOf(o.optString("weather_icon", "").trim().toIntOrNull())
        val apparent = o.optDouble("feels_like", Double.NaN).let { if (it.isNaN()) temp else it }
        val weather = JSONObject()
            .put("city", name)
            .put("summary", summary)
            .put("temperatureC", temp)
            .put("apparentC", apparent)
            .put("humidityPercent", humidity)
            .put("windKph", kphOf(o.optString("wind_power", "")))
            .put("code", iconCode)
            .put("observedAt", observedAtOf(o.optString("report_time", "")))
        return Result(
            ok = true,
            city = name,
            tempText = Math.round(temp).toString() + "\u00B0C",
            desc = summary,
            icon = iconOf(iconCode),
            weather = weather,
            region = o.optString("province", "").trim(),
        )
    }

    /** ② 回落：Open-Meteo（城市留空时先 ip-api 定位城市名）。 */
    private fun fetchOpenMeteo(city: String): Result {
        val cityQuery = city.ifEmpty {
            try {
                val lo = JSONObject(get("http://ip-api.com/json/?lang=zh-CN&fields=status,message,city"))
                if (lo.optString("status") != "success") {
                    return Result(false, reason = "定位失败：" + lo.optString("message", "未知原因"))
                }
                lo.optString("city", "").trim()
            } catch (e: Exception) {
                return Result(false, reason = "获取位置失败：" + (e.message ?: "网络异常"))
            }
        }
        if (cityQuery.isEmpty()) return Result(false, reason = "定位失败：没有城市名")
        return try {
            val place = searchPlace(cityQuery)
                ?: alternateCityName(cityQuery)?.let { searchPlace(it) }
                ?: return Result(false, reason = "找不到城市「" + cityQuery + "」")
            val (name, lat, lon) = place
            val wUrl = FORECAST_URL + "?latitude=" + lat + "&longitude=" + lon +
                "&current=" + CURRENT_FIELDS + "&timezone=auto"
            val cur = JSONObject(get(wUrl)).optJSONObject("current")
                ?: return Result(false, reason = "天气数据为空")
            val temp = cur.optDouble("temperature_2m", Double.NaN)
            val code = cur.optInt("weather_code", -1)
            if (temp.isNaN()) return Result(false, reason = "天气数据解析失败")
            val apparent = cur.optDouble("apparent_temperature", Double.NaN).let { if (it.isNaN()) temp else it }
            val humidity = cur.optDouble("relative_humidity_2m", 0.0)
            val wind = cur.optDouble("wind_speed_10m", 0.0)
            val desc = wmoText(code)
            val weather = JSONObject()
                .put("city", name)
                .put("summary", desc)
                .put("temperatureC", temp)
                .put("apparentC", apparent)
                .put("humidityPercent", humidity)
                .put("windKph", wind)
                .put("code", code)
                .put("observedAt", cur.optString("time", "").let { t ->
                    val hm = Regex("T(\\d{2}:\\d{2})").find(t)?.groupValues?.get(1)
                    hm ?: observedAtOf(null)
                })
            Result(
                ok = true,
                city = name,
                tempText = Math.round(temp).toString() + "\u00B0C",
                desc = desc,
                icon = iconOf(code),
                weather = weather,
            )
        } catch (e: Exception) {
            Result(false, reason = "获取天气失败：" + (e.message ?: "网络异常"))
        }
    }

    /** 同步取数（后台线程）：uapis 首选，失败静默回落 Open-Meteo。 */
    private fun fetchBlocking(ctx: Context, cityOverride: String?): Result {
        val city = (cityOverride ?: Store.prefStr(ctx, "weatherCity", "")).trim()
        return fetchBlockingCity(ctx, city)
    }

    /** 按已确定的城市取数（空串 = 按 IP 定位）。 */
    private fun fetchBlockingCity(ctx: Context, city: String): Result {
        try {
            val hit = fetchUapi(city)
            if (hit != null) return hit
            android.util.Log.w("dsh-pet", "uapis 天气字段不全，回落 Open-Meteo")
        } catch (e: Exception) {
            android.util.Log.w("dsh-pet", "uapis 天气失败，回落 Open-Meteo: ${e.message}")
        }
        return fetchOpenMeteo(city)
    }

    private fun get(url: String): String {
        val req = Request.Builder().url(url).header("User-Agent", "dsh-pet-android").build()
        client.newCall(req).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw RuntimeException("HTTP " + resp.code)
            return body
        }
    }

    /** 总开关：与气泡同一份偏好（ui-settings.json 的 flags.weatherEnabled）。 */
    fun isEnabled(ctx: Context): Boolean = Store.prefBool(ctx, "weatherEnabled", false)

    /** 异步查询并在结果就绪后主线程回调。开关关闭时直接回调，不发请求。 */
    fun query(ctx: Context, cb: (Result) -> Unit) {
        queryWithCity(ctx, null, cb)
    }

    /**
     * 同步取数（阻塞，必须在后台线程调）：供 JS 侧 /environment 使用。
     *
     * @param cityOverride 空串 = 按 IP 定位（忽略设置里的城市）；null 或 "" 之外的调用请传 null
     * @param fresh 保留（不缓存，永远取实时）
     */
    fun fetchFacts(ctx: Context, cityOverride: String?, fresh: Boolean): Result {
        if (!isEnabled(ctx)) return Result(false, reason = "天气未开启：请先在设置页打开「启用天气」")
        // 桥参数只能传字符串：空串 = 按出口 IP 定位（忽略设置里的城市）；
        // 其余（包括 '\u0000' 这种“未指定”标记）一律按设置里的 weatherCity。
        val city = if (cityOverride == "") "" else Store.prefStr(ctx, "weatherCity", "").trim()
        return fetchBlockingCity(ctx, city)
    }

    /** 同上，但可临时指定城市（`null` = 用设置页里配的 weatherCity；空串 = 按 IP 定位）。 */
    fun queryWithCity(ctx: Context, cityOverride: String?, cb: (Result) -> Unit) {
        if (!isEnabled(ctx)) {
            cb(Result(false, reason = "天气未开启：请先在设置页打开「启用天气」"))
            return
        }
        pool.execute {
            val r = fetchBlocking(ctx, cityOverride)
            android.os.Handler(android.os.Looper.getMainLooper()).post { cb(r) }
        }
    }
}
