#include <errno.h>
#include <libproc.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/sysctl.h>
#include <unistd.h>

static uint64_t identity(int pid) {
    struct proc_bsdinfo info;
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info) ||
        info.pbi_uid != getuid() || info.pbi_status == SZOMB) return 0;
    return info.pbi_start_tvsec * UINT64_C(1000000) + info.pbi_start_tvusec;
}

static int args(int pid, uint64_t start) {
    int max = 0;
    size_t length = sizeof(max);
    if (sysctlbyname("kern.argmax", &max, &length, NULL, 0) || max <= 0) return 1;
    char *buffer = malloc((size_t)max);
    if (!buffer) return 1;
    length = (size_t)max;
    int mib[] = { CTL_KERN, KERN_PROCARGS2, pid };
    if (sysctl(mib, 3, buffer, &length, NULL, 0) || length <= sizeof(int) || identity(pid) != start) {
        free(buffer);
        return 1;
    }
    int argc;
    memcpy(&argc, buffer, sizeof(argc));
    char *p = buffer + sizeof(argc), *end = buffer + length;
    while (p < end && *p) p++;                  /* executable path */
    while (p < end && !*p) p++;                 /* alignment padding */
    char *argv = p;
    for (int i = 0; i < argc; i++) {
        char *nul = memchr(p, '\0', (size_t)(end - p));
        if (!nul) { free(buffer); return 1; }
        p = nul + 1;
    }
    size_t size = (size_t)(p - argv);
    int result = argc > 0 && fwrite(argv, 1, size, stdout) == size ? 0 : 1;
    free(buffer);
    return result;
}

int main(int argc, char **argv) {
    if (argc < 3 || argc > 5) return 2;
    char *end;
    long numeric = strtol(argv[2], &end, 10);
    if (*end || numeric <= 1 || numeric > INT32_MAX) return 2;
    int pid = (int)numeric;
    uint64_t start = identity(pid);
    if (!start) return 1;
    if (argc == 3 && !strcmp(argv[1], "identity")) {
        printf("%llu\n", (unsigned long long)start);
        return 0;
    }
    if (argc == 3 && !strcmp(argv[1], "args")) return args(pid, start);
    if (argc == 5 && !strcmp(argv[1], "signal")) {
        uint64_t expected = strtoull(argv[3], &end, 10);
        if (*end || start != expected) return 1;
        int sig = !strcmp(argv[4], "SIGTERM") ? SIGTERM : !strcmp(argv[4], "SIGKILL") ? SIGKILL : 0;
        if (!sig) return 2;
        return kill(pid, sig) && errno != ESRCH ? 1 : 0;
    }
    return 2;
}
