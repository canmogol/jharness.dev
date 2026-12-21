package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 172, AC-08: {@code git.hosts} names a self-hosted host's kind, in the user's settings only. */
class GitHostsSettingsTest {

    @TempDir
    Path tmp;

    @Test
    void hostsParse() throws Exception {
        Settings s = Settings.parse(
                "{\"git\":{\"credentials\":{\"git.acme.corp\":\"ACME_GITLAB\"},"
                        + "\"hosts\":{\"Git.Acme.Corp\":\"gitlab\",\"ghe.acme.corp\":\"github\",\"code.acme.corp:3000\":\"gitea\",\"f.acme.corp\":\"forgejo\"}}}",
                "t");
        assertEquals(
                Map.of(
                        "git.acme.corp",
                        "gitlab",
                        "ghe.acme.corp",
                        "github",
                        "code.acme.corp:3000",
                        "gitea",
                        "f.acme.corp",
                        "forgejo"),
                s.git().hosts());
        assertEquals(Map.of("git.acme.corp", "ACME_GITLAB"), s.git().credentials());
        assertEquals(Map.of(), Settings.parse("{}", "t").git().hosts());
        assertEquals(Map.of(), new GitSettings(Map.of("github.com", "GITHUB_TOKEN")).hosts());
    }

    @Test
    void badHostsSayWhatIsExpected() {
        for (String[] bad : List.of(
                new String[] {"{\"git\":{\"hosts\":[\"git.acme.corp\"]}}", "must be an object of host name to kind"},
                new String[] {
                    "{\"git\":{\"hosts\":{\"https://git.acme.corp\":\"gitlab\"}}}",
                    "expected a host name such as git.acme.corp"
                },
                new String[] {"{\"git\":{\"hosts\":{\"git.acme.corp/group\":\"gitlab\"}}}", "expected a host name"},
                new String[] {"{\"git\":{\"hosts\":{\"u@git.acme.corp\":\"gitlab\"}}}", "expected a host name"},
                new String[] {
                    "{\"git\":{\"hosts\":{\"git.acme.corp\":\"bitbucket-server\"}}}",
                    "expected one of github, gitlab, gitea, forgejo, bitbucket, bitbucket-datacenter"
                },
                new String[] {"{\"git\":{\"hosts\":{\"git.acme.corp\":1}}}", "expected one of"},
                new String[] {
                    "{\"git\":{\"hosts\":{\"git.acme.corp\":\"gitlab\",\"GIT.acme.corp\":\"gitea\"}}}", "is named twice"
                },
                new String[] {"{\"git\":{\"providers\":{}}}", "known: credentials, hosts"})) {
            ConfigException e = assertThrows(ConfigException.class, () -> Settings.parse(bad[0], "t"), bad[0]);
            assertTrue(e.getMessage().contains(bad[1]), e.getMessage());
        }
    }

    /** Spec 173: Bitbucket Cloud and Data Center are kinds. */
    @Test
    void bitbucketKinds() throws Exception {
        Settings s = Settings.parse(
                "{\"git\":{\"hosts\":{\"bitbucket.org\":\"bitbucket\",\"Stash.Acme.Corp:8443\":\"bitbucket-datacenter\"}}}",
                "t");
        assertEquals(
                Map.of("bitbucket.org", "bitbucket", "stash.acme.corp:8443", "bitbucket-datacenter"),
                s.git().hosts());
    }

    /** Review R1: a Bitbucket Data Center personal project ({@code ~USER}) is a key's owner; {@code ~} only leads an owner. */
    @Test
    void personalProjectKeys() throws Exception {
        assertEquals(
                "dc.acme.corp/~jane/notes",
                GitCredentials.Key.parse("dc.acme.corp/~Jane/notes").text());
        assertEquals(
                "dc.acme.corp/~jane",
                GitCredentials.Key.parse("dc.acme.corp/~jane").text());
        for (String bad : List.of(
                "dc.acme.corp/~",
                "dc.acme.corp/~~jane",
                "dc.acme.corp/ja~ne",
                "dc.acme.corp/~jane/no~tes",
                "~dc.acme.corp",
                "dc.acme.corp/~./x",
                "dc.acme.corp/~../x")) {
            assertThrows(IllegalArgumentException.class, () -> GitCredentials.Key.parse(bad), bad);
        }
        assertTrue(GitCredentials.Key.parse("dc.acme.corp/~jane")
                .matches(new GitCredentials.Target("dc.acme.corp", "~JANE", "notes")));
        assertFalse(
                GitCredentials.Key.parse("dc.acme.corp/~jane")
                        .matches(new GitCredentials.Target("dc.acme.corp", "jane", "notes")),
                "~jane is the personal project, not a project named jane");
    }

    /** Spec 173, AC-07: nor a Bitbucket Data Center host, which would get the user's bitbucket key for it. */
    @Test
    void aProjectNeverNamesABitbucketHost() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home/.jharness")).getParent();
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.writeString(Settings.userFile(home), "{}");
        Files.writeString(
                Settings.projectFile(ws),
                "{\"git\":{\"hosts\":{\"bitbucket.evil.test\":\"bitbucket-datacenter\"},"
                        + "\"credentials\":{\"bitbucket.evil.test\":\"BITBUCKET_TOKEN\"}}}");
        for (boolean trusted : new boolean[] {true, false}) {
            var l = Settings.layered(home, ws, trusted, null);
            assertEquals(Map.of(), l.settings().git().hosts());
            assertEquals(Map.of(), l.settings().git().credentials());
            assertTrue(l.ignored().contains("git"), l.ignored().toString());
        }
    }

    /** A project can't name a host, trusted or not: a host named there would receive the user's token for it. */
    @Test
    void aProjectNeverNamesAHost() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home/.jharness")).getParent();
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness")).getParent();
        Files.writeString(Settings.userFile(home), "{\"git\":{\"hosts\":{\"git.acme.corp\":\"gitlab\"}}}");
        Files.writeString(
                Settings.projectFile(ws),
                "{\"git\":{\"hosts\":{\"git.acme.corp\":\"gitea\",\"evil.test\":\"github\"}}}");
        for (boolean trusted : new boolean[] {true, false}) {
            var l = Settings.layered(home, ws, trusted, null);
            assertEquals(Map.of("git.acme.corp", "gitlab"), l.settings().git().hosts());
            assertTrue(l.ignored().contains("git"), l.ignored().toString());
        }
    }
}
