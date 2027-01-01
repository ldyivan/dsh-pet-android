package com.dsh.pet

import java.time.LocalDate

/** One 2027 greeting, not an annual reminder. Device-local calendar, inclusive of 元宵. */
object NewYearPolicy {
    val firstDay: LocalDate = LocalDate.of(2027, 1, 1)
    // Hong Kong Observatory 2027 calendar: 正月十五 = 2027-02-20.
    // https://www.hko.gov.hk/tc/gts/time/calendar/text/files/T2027c.txt
    val lastDay: LocalDate = LocalDate.of(2027, 2, 20)
    const val SHOWN = "newYear2027Shown"
    const val COLLECTED = "newYear2027Collected"
    fun shouldShow(date: LocalDate, shown: Boolean) = !shown && !date.isBefore(firstDay) && !date.isAfter(lastDay)
}
