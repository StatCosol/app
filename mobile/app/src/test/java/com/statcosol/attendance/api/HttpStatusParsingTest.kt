package com.statcosol.attendance.api

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException

class HttpStatusParsingTest {

    @Test
    fun `does not misclassify port 443 network failures as HTTP 4xx`() {
        val err = IOException("Failed to connect to app.statcosol.com/20.198.10.42:443")
        assertEquals(0, MobileAttendanceApiClient.parseHttpStatus(err))
    }

    @Test
    fun `extracts typed HTTP status code from MobileHttpStatusException`() {
        val err = MobileHttpStatusException(422, "/api/v1/mobile-attendance/punches 422: invalid")
        assertEquals(422, MobileAttendanceApiClient.parseHttpStatus(err))
    }

    @Test
    fun `extracts legacy path-prefixed HTTP status codes without matching arbitrary numbers`() {
        val legacy = IOException("/api/v1/mobile-attendance/punches 400: bad payload")
        assertEquals(400, MobileAttendanceApiClient.parseHttpStatus(legacy))

        val timeout = IOException("Read timed out after 300 ms on 10.0.0.1:443")
        assertEquals(0, MobileAttendanceApiClient.parseHttpStatus(timeout))
    }
}
