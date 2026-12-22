'use strict';

const DAY_NAMES = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MAX_BACKTRACK_STEPS = 250000;

function sanitizeString(value, fallback = '') {
    if (typeof value !== 'string') return fallback;
    return value.trim().slice(0, 200);
}

function clampInt(value, min, max, fallback) {
    const parsed = parseInt(value, 10);
    if (Number.isNaN(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function generateTimetable(rawInput) {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        return { success: false, error: 'Invalid input: expected a JSON configuration object.' };
    }

    const workingDays = clampInt(rawInput.workingDays, 1, 6, 5);
    const periodsPerDay = clampInt(rawInput.periodsPerDay, 1, 10, 8);
    const breakAfterPeriod = clampInt(rawInput.breakAfterPeriod, 0, periodsPerDay, 0);

    const roomsInput = Array.isArray(rawInput.rooms) ? rawInput.rooms.slice(0, 200) : [];
    const rooms = roomsInput
        .map(r => ({
            id: sanitizeString(r && r.id),
            type: sanitizeString(r && r.type, 'Classroom') === 'Laboratory' ? 'Laboratory' : 'Classroom',
            capacity: clampInt(r && r.capacity, 1, 2000, 60)
        }))
        .filter(r => r.id.length > 0);

    const sectionsInput = Array.isArray(rawInput.sections) ? rawInput.sections.slice(0, 50) : [];
    const sections = [];
    const sectionIndexByName = new Map();

    function ensureSection(name, meta = {}) {
        const cleanName = sanitizeString(name);
        if (!cleanName) return -1;
        if (sectionIndexByName.has(cleanName)) {
            const idx = sectionIndexByName.get(cleanName);
            if (meta.course) sections[idx].course = meta.course;
            if (meta.semester) sections[idx].semester = meta.semester;
            if (meta.coordinator) sections[idx].coordinator = meta.coordinator;
            if (meta.studentStrength) sections[idx].studentStrength = meta.studentStrength;
            return idx;
        }
        if (sections.length >= 50) return -1;
        const idx = sections.length;
        sections.push({
            name: cleanName,
            course: sanitizeString(meta.course || rawInput.courseName, 'B.Tech C.S.E'),
            semester: sanitizeString(meta.semester || rawInput.semester, 'III'),
            coordinator: sanitizeString(meta.coordinator, ''),
            studentStrength: clampInt(meta.studentStrength, 1, 1000, 60),
            grid: Array.from({ length: workingDays }, () => Array(periodsPerDay).fill(null))
        });
        sectionIndexByName.set(cleanName, idx);
        return idx;
    }

    for (const s of sectionsInput) {
        if (!s || typeof s !== 'object') continue;
        ensureSection(s.name, {
            course: s.course,
            semester: s.semester,
            coordinator: s.coordinator,
            studentStrength: s.studentStrength || s.strength || 60
        });
    }

    if (sections.length === 0) {
        return { success: false, error: 'At least one named section is required.' };
    }

    const assignmentsInput = Array.isArray(rawInput.assignments) ? rawInput.assignments.slice(0, 300) : [];
    if (assignmentsInput.length === 0) {
        return { success: false, error: 'At least one class assignment is required.' };
    }

    const requests = [];
    for (const a of assignmentsInput) {
        if (!a || typeof a !== 'object') continue;
        const subjectCode = sanitizeString(a.subjectCode || a.code);
        if (!subjectCode) continue;

        const subjectName = sanitizeString(a.subjectName || a.name, subjectCode);
        const facultyName = sanitizeString(a.facultyName || a.faculty, 'TBD') || 'TBD';
        const roomName = sanitizeString(a.roomName, 'TBD') || 'TBD';
        const isLab = Boolean(a.isLab);
        const category = sanitizeString(a.category, isLab ? 'LABS' : 'CORE') || 'CORE';
        const hoursPerWeek = clampInt(a.hoursPerWeek || a.hours, 1, 20, 3);
        const isCombined = Boolean(a.isCombined);
        const combinedLabel = sanitizeString(a.combinedLabel, '');

        let targetNames = [];
        if (isCombined && Array.isArray(a.sections) && a.sections.length > 0) {
            targetNames = a.sections.map(n => sanitizeString(n)).filter(Boolean);
        } else if (a.sectionName || a.section) {
            targetNames = [sanitizeString(a.sectionName || a.section)].filter(Boolean);
        }
        if (targetNames.length === 0) continue;

        const targetIndices = [];
        let requiredStrength = 0;
        for (const tName of targetNames) {
            const idx = ensureSection(tName);
            if (idx !== -1 && !targetIndices.includes(idx)) {
                targetIndices.push(idx);
                requiredStrength += sections[idx].studentStrength;
            }
        }
        if (targetIndices.length === 0) continue;

        const effectiveCombinedLabel = isCombined
            ? (combinedLabel || `Combined ${targetNames.join('+')}`)
            : '';

        if (isLab) {
            const labBlocks = hoursPerWeek >= 2 ? Math.floor(hoursPerWeek / 2) : 1;
            for (let b = 0; b < labBlocks; b++) {
                requests.push({
                    subjectCode,
                    subjectName,
                    facultyName,
                    roomName,
                    duration: Math.min(2, periodsPerDay),
                    priority: 10 + (isCombined ? 2 : 0),
                    isLab: true,
                    isCombined,
                    combinedLabel: effectiveCombinedLabel,
                    category,
                    targetIndices,
                    requiredStrength
                });
            }
        } else {
            for (let h = 0; h < hoursPerWeek; h++) {
                requests.push({
                    subjectCode,
                    subjectName,
                    facultyName,
                    roomName,
                    duration: 1,
                    priority: 5 + (hoursPerWeek >= 4 ? 2 : 0) + (isCombined ? 2 : 0),
                    isLab: false,
                    isCombined,
                    combinedLabel: effectiveCombinedLabel,
                    category,
                    targetIndices,
                    requiredStrength
                });
            }
        }
    }

    if (requests.length === 0) {
        return { success: false, error: 'No valid scheduling requests could be created from assignments.' };
    }

    // Sort highest priority first (labs and combined classes first)
    requests.sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        if (b.duration !== a.duration) return b.duration - a.duration;
        return b.requiredStrength - a.requiredStrength;
    });

    const hasLabRooms = rooms.some(r => r.type === 'Laboratory');
    const hasClassRooms = rooms.some(r => r.type === 'Classroom');

    function hasFacultyConflict(day, slot, facultyName) {
        if (!facultyName || facultyName === 'TBD') return false;
        for (const sec of sections) {
            const cell = sec.grid[day][slot];
            if (cell && cell.facultyName === facultyName) return true;
        }
        return false;
    }

    function hasRoomConflict(day, slot, roomId) {
        if (!roomId || roomId === 'TBD') return false;
        for (const sec of sections) {
            const cell = sec.grid[day][slot];
            if (cell && cell.roomName === roomId) return true;
        }
        return false;
    }

    function subjectAlreadyOnDay(secIdx, day, subjectCode) {
        const row = sections[secIdx].grid[day];
        for (let p = 0; p < periodsPerDay; p++) {
            if (row[p] && row[p].subjectCode === subjectCode) return true;
        }
        return false;
    }

    function isSlotBasicValid(req, day, slot) {
        if (slot < 0 || slot + req.duration > periodsPerDay) return false;

        // Avoid crossing or landing directly on the break boundary
        if (breakAfterPeriod > 0 && req.duration > 1) {
            if (slot < breakAfterPeriod && slot + req.duration > breakAfterPeriod) {
                return false;
            }
        }

        for (let k = 0; k < req.duration; k++) {
            const curSlot = slot + k;
            for (const secIdx of req.targetIndices) {
                if (sections[secIdx].grid[day][curSlot] !== null) return false;
            }
            if (hasFacultyConflict(day, curSlot, req.facultyName)) return false;
        }
        return true;
    }

    function isRoomSuitableAndFree(room, day, slot, req) {
        if (req.requiredStrength > 0 && room.capacity < req.requiredStrength) return false;
        const reqType = req.isLab ? 'Laboratory' : 'Classroom';
        if ((req.isLab && hasLabRooms && room.type !== reqType) ||
            (!req.isLab && hasClassRooms && room.type !== reqType)) {
            return false;
        }
        for (let k = 0; k < req.duration; k++) {
            if (hasRoomConflict(day, slot + k, room.id)) return false;
        }
        return true;
    }

    function getDayLoad(targetIndices, day) {
        let load = 0;
        for (const secIdx of targetIndices) {
            const row = sections[secIdx].grid[day];
            for (let p = 0; p < periodsPerDay; p++) {
                if (row[p] !== null) load++;
            }
        }
        return load;
    }

    function place(req, day, slot, assignedRoom) {
        const cell = {
            subjectCode: req.subjectCode,
            subjectName: req.subjectName,
            facultyName: req.facultyName,
            roomName: assignedRoom,
            isLab: req.isLab,
            isCombined: req.isCombined,
            combinedLabel: req.combinedLabel,
            category: req.category
        };
        for (const secIdx of req.targetIndices) {
            for (let k = 0; k < req.duration; k++) {
                sections[secIdx].grid[day][slot + k] = cell;
            }
        }
    }

    function unplace(req, day, slot) {
        for (const secIdx of req.targetIndices) {
            for (let k = 0; k < req.duration; k++) {
                sections[secIdx].grid[day][slot + k] = null;
            }
        }
    }

    let steps = 0;
    let timedOut = false;

    function backtrack(index) {
        if (index === requests.length) return true;
        if (++steps > MAX_BACKTRACK_STEPS) {
            timedOut = true;
            return false;
        }

        const req = requests[index];

        // Order days by current load ascending so classes spread evenly across the week (Mon-Fri/Sat)
        const dayOrder = Array.from({ length: workingDays }, (_, d) => d)
            .sort((a, b) => getDayLoad(req.targetIndices, a) - getDayLoad(req.targetIndices, b));

        for (let pass = 0; pass < 2; pass++) {
            for (const day of dayOrder) {
                if (pass === 0 && !req.isLab) {
                    const dup = req.targetIndices.some(secIdx => subjectAlreadyOnDay(secIdx, day, req.subjectCode));
                    if (dup) continue;
                }

                for (let slot = 0; slot < periodsPerDay; slot++) {
                    if (!isSlotBasicValid(req, day, slot)) continue;

                    if (rooms.length > 0) {
                        if (req.roomName && req.roomName !== 'TBD') {
                            const fixedRoom = rooms.find(r => r.id === req.roomName);
                            if (fixedRoom && isRoomSuitableAndFree(fixedRoom, day, slot, req)) {
                                place(req, day, slot, fixedRoom.id);
                                if (backtrack(index + 1)) return true;
                                unplace(req, day, slot);
                            }
                        } else {
                            // Prefer smallest room that fits (best-fit) to save large auditoriums for combined classes
                            const candidateRooms = rooms
                                .filter(r => isRoomSuitableAndFree(r, day, slot, req))
                                .sort((a, b) => a.capacity - b.capacity);

                            for (const room of candidateRooms) {
                                place(req, day, slot, room.id);
                                if (backtrack(index + 1)) return true;
                                unplace(req, day, slot);
                                if (timedOut) return false;
                            }
                        }
                    } else {
                        let conflict = false;
                        if (req.roomName && req.roomName !== 'TBD') {
                            for (let k = 0; k < req.duration; k++) {
                                if (hasRoomConflict(day, slot + k, req.roomName)) {
                                    conflict = true;
                                    break;
                                }
                            }
                        }
                        if (!conflict) {
                            place(req, day, slot, req.roomName || 'TBD');
                            if (backtrack(index + 1)) return true;
                            unplace(req, day, slot);
                        }
                    }
                    if (timedOut) return false;
                }
            }
        }
        return false;
    }

    const ok = backtrack(0);
    if (!ok) {
        return {
            success: false,
            error: timedOut
                ? 'Scheduling search limit reached. Try adding more rooms/slots or reducing constraints.'
                : 'Backtracking failed: could not satisfy all faculty, room, capacity, and section constraints.'
        };
    }

    const timeSlots = Array.isArray(rawInput.timeSlotLabels) && rawInput.timeSlotLabels.length > 0
        ? rawInput.timeSlotLabels.slice(0, periodsPerDay).map(t => sanitizeString(String(t)))
        : Array.from({ length: periodsPerDay }, (_, i) => `Period ${i + 1}`);

    const outputSections = sections.map(sec => {
        const seenCodes = new Set();
        const subjects = [];
        for (let d = 0; d < workingDays; d++) {
            for (let p = 0; p < periodsPerDay; p++) {
                const cell = sec.grid[d][p];
                if (cell && !seenCodes.has(cell.subjectCode)) {
                    seenCodes.add(cell.subjectCode);
                    subjects.push({
                        subjectCode: cell.subjectCode,
                        subjectName: cell.subjectName,
                        facultyName: cell.facultyName,
                        roomName: cell.roomName,
                        isLab: cell.isLab,
                        isCombined: cell.isCombined,
                        combinedLabel: cell.combinedLabel,
                        category: cell.category
                    });
                }
            }
        }
        return {
            sectionName: sec.name,
            courseName: sec.course,
            semester: sec.semester,
            studentStrength: sec.studentStrength,
            classCoordinator: sec.coordinator,
            timetable: sec.grid,
            subjects
        };
    });

    return {
        success: true,
        universityName: sanitizeString(rawInput.universityName, 'Institution Name'),
        departmentName: sanitizeString(rawInput.departmentName, 'Department'),
        courseName: sanitizeString(rawInput.courseName, ''),
        academicYear: sanitizeString(rawInput.academicYear, ''),
        semester: sanitizeString(rawInput.semester, ''),
        wefDate: sanitizeString(rawInput.wefDate, ''),
        workingDays,
        periodsPerDay,
        breakAfterPeriod,
        timeSlots,
        days: DAY_NAMES.slice(0, workingDays),
        sections: outputSections
    };
}

module.exports = { generateTimetable };
