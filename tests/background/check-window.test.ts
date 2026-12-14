import {
    CHECK_WINDOW_GRACE_MS,
    closeWindow,
    getWindowHosts,
    isCheckUrl,
    isHostInWindow,
    openWindow,
} from '../../src/background/check-window';

// Unit-тесты окна проверки: пропуск событий и запас после закрытия.
describe('check window module', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        // Окно и таймер закрытия — состояние модуля в памяти: гасим, чтобы не текло между тестами
        for (const host of getWindowHosts()) {
            closeWindow(host);
        }
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
    });

    it('check window: открытый хост находится в окне', () => {
        openWindow('api.openai.com');

        expect(isHostInWindow('api.openai.com')).toBe(true);
    });

    it('check window: хост, для которого окно не открывали, в окне не числится', () => {
        expect(isHostInWindow('never-opened.example.com')).toBe(false);
    });

    it('check window: после closeWindow хост остаётся в окне в течение CHECK_WINDOW_GRACE_MS', () => {
        openWindow('api.openai.com');
        closeWindow('api.openai.com');
        jest.advanceTimersByTime(CHECK_WINDOW_GRACE_MS - 1);

        expect(isHostInWindow('api.openai.com')).toBe(true);
    });

    it('check window: по истечении CHECK_WINDOW_GRACE_MS после закрытия хост выходит из окна', () => {
        openWindow('api.openai.com');
        closeWindow('api.openai.com');
        jest.advanceTimersByTime(CHECK_WINDOW_GRACE_MS + 1);

        expect(isHostInWindow('api.openai.com')).toBe(false);
    });

    it('check window: повторный openWindow отменяет запланированное закрытие', () => {
        openWindow('api.openai.com');
        closeWindow('api.openai.com');
        openWindow('api.openai.com');
        jest.advanceTimersByTime(CHECK_WINDOW_GRACE_MS + 1);

        expect(isHostInWindow('api.openai.com')).toBe(true);
    });

    it('check window: isCheckUrl распознаёт метку _pulse_check= в URL', () => {
        expect(isCheckUrl('http://example.com/?_pulse_check=abc123')).toBe(true);
        expect(isCheckUrl('https://api.openai.com/v1/models')).toBe(false);
    });
});
