import java.io.IOException;
import java.io.InputStream;
import java.lang.classfile.Annotation;
import java.lang.classfile.AnnotationElement;
import java.lang.classfile.AnnotationValue;
import java.lang.classfile.Attributes;
import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassModel;
import java.lang.classfile.CodeModel;
import java.lang.classfile.FieldModel;
import java.lang.classfile.MethodModel;
import java.lang.classfile.attribute.RuntimeVisibleAnnotationsAttribute;
import java.lang.classfile.attribute.RuntimeVisibleParameterAnnotationsAttribute;
import java.lang.classfile.constantpool.ClassEntry;
import java.lang.classfile.constantpool.LoadableConstantEntry;
import java.lang.classfile.constantpool.MemberRefEntry;
import java.lang.classfile.constantpool.MethodHandleEntry;
import java.lang.classfile.constantpool.MethodTypeEntry;
import java.lang.classfile.constantpool.StringEntry;
import java.lang.classfile.instruction.ConstantInstruction;
import java.lang.classfile.instruction.ExceptionCatch;
import java.lang.classfile.instruction.FieldInstruction;
import java.lang.classfile.instruction.InvokeDynamicInstruction;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.classfile.instruction.NewMultiArrayInstruction;
import java.lang.classfile.instruction.NewObjectInstruction;
import java.lang.classfile.instruction.NewReferenceArrayInstruction;
import java.lang.classfile.instruction.TypeCheckInstruction;
import java.lang.reflect.AccessFlag;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.jar.JarFile;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Unused code across the Maven modules (spec 182, D-218). Reads the compiled classes of every module the root pom names
 * ({@code MODULE/target/classes} and {@code MODULE/target/test-classes}, so run {@code mvn -DskipTests package} first) and
 * reports each class, method, constructor and field of the main code that nothing refers to: unused, or used only by
 * tests. An unused one is either removed or listed in {@code config/unused-code-allowlist.txt} with its reason; a listed
 * one that is no longer found fails too, so the list only shrinks with the code. Code used only by tests is a report
 * (printed, and in the CI job summary), not a gate.
 *
 * <p>What counts as a use: a reference from another class's code, descriptors, signatures or annotations; a call through
 * a supertype or subtype (dynamic dispatch, both ways); a method that overrides one outside the project (the JDK or a
 * library calls it); a class named in a resource file, a {@code pom.xml} or a string constant (reflection, services,
 * Native Image configuration), which keeps all its members; any member with a runtime-visible annotation; a
 * {@code main} method. Not reported: synthetic and bridge members (their targets are followed), anonymous and local
 * classes, enum constants and their {@code values}/{@code valueOf}, record components and canonical constructors, no-arg
 * and private constructors, {@code static final} constants (javac copies them into the code that reads them), and
 * serialization hooks.
 *
 * <pre>
 *   java scripts/UnusedCode.java [ROOT]            compare with the allowlist; exit 1 on a new or stale entry
 *   java scripts/UnusedCode.java --list [ROOT]     print every finding, allowlisted or not
 * </pre>
 *
 * Library supertypes are read from {@code MODULE/target/unused-code-classpath.txt} when present (written by {@code mvn
 * ... org.apache.maven.plugins:maven-dependency-plugin:build-classpath -Dmdep.outputFile=target/unused-code-classpath.txt});
 * without them, a method of a class with an unknown supertype is taken as an override.
 */
public final class UnusedCode {

    static final String ALLOWLIST = "config/unused-code-allowlist.txt";
    static final String CLASSPATH_FILE = "target/unused-code-classpath.txt";
    static final Pattern DESCRIPTOR_CLASS = Pattern.compile("L([A-Za-z0-9_$/]+)[;<]");
    static final Pattern DOTTED_NAME = Pattern.compile("\\bdev\\.jharness(?:\\.[A-Za-z0-9_$]+)+");
    static final Pattern MODULE = Pattern.compile("<module>([^<]+)</module>");
    static final Pattern ANONYMOUS = Pattern.compile("\\$\\d");
    static final Set<String> SERIALIZATION =
            Set.of("writeObject", "readObject", "readObjectNoData", "readResolve", "writeReplace");

    /** How a finding is used: {@code UNUSED} by nothing, {@code TEST_ONLY} only by test code. */
    enum Kind {
        UNUSED,
        TEST_ONLY
    }

    /** One finding: the module, the member's key ({@code a.b.C}, {@code a.b.C#m(String,int)} or {@code a.b.C#field}). */
    record Finding(String module, String key, Kind kind) {
        String line() {
            return key + "  (" + module + (kind == Kind.TEST_ONLY ? ", used only by tests" : ", unused") + ")";
        }
    }

    /** A class: from the project (main or test code) or from the JDK or a library. */
    static final class Type {
        final String name;
        final String module;
        final boolean test;
        final ClassModel model;
        final String superName;
        final List<String> interfaces = new ArrayList<>();
        /** name + descriptor of each method; and of the fields, by name. */
        final Map<String, MethodModel> methods = new LinkedHashMap<>();

        final Map<String, FieldModel> fields = new LinkedHashMap<>();

        Type(String module, boolean test, ClassModel model) {
            this.module = module;
            this.test = test;
            this.model = model;
            this.name = model.thisClass().asInternalName();
            this.superName = model.superclass().map(ClassEntry::asInternalName).orElse(null);
            model.interfaces().forEach(i -> interfaces.add(i.asInternalName()));
            for (MethodModel m : model.methods()) {
                methods.put(m.methodName().stringValue() + m.methodType().stringValue(), m);
            }
            for (FieldModel f : model.fields()) {
                fields.put(f.fieldName().stringValue(), f);
            }
        }

        boolean project() {
            return module != null;
        }
    }

    final Path root;
    final Map<String, Type> project = new LinkedHashMap<>();
    final Map<String, Optional<Type>> external = new HashMap<>();
    final Map<String, Path> libraryEntries = new HashMap<>();
    final Map<String, Set<String>> subtypes = new HashMap<>();
    /** Uses of members by key, and of classes by name: from main code, from test code. */
    final Set<String> usedByMain = new HashSet<>();

    final Set<String> usedByTest = new HashSet<>();
    /** Classes whose every member counts as used (named outside the class files). */
    final Set<String> reflective = new HashSet<>();

    final Map<String, String> bridgeTargets = new HashMap<>();
    /** The string and class constants of the class being walked. */
    private final Set<String> strings = new HashSet<>();

    private final Set<String> loadedClasses = new HashSet<>();

    UnusedCode(Path root) {
        this.root = root;
    }

    // ---------------------------------------------------------------- loading

    static List<String> modules(Path root) throws IOException {
        List<String> out = new ArrayList<>();
        Matcher m = MODULE.matcher(Files.readString(root.resolve("pom.xml")));
        while (m.find()) {
            out.add(m.group(1).trim());
        }
        return out;
    }

    void load() throws IOException {
        for (String module : modules(root)) {
            Path dir = root.resolve(module);
            if (Files.isDirectory(dir.resolve("src/main/java")) && !Files.isDirectory(dir.resolve("target/classes"))) {
                throw new IllegalStateException(module + " isn't compiled: run mvn -DskipTests package first");
            }
            loadClasses(module, dir.resolve("target/classes"), false);
            loadClasses(module, dir.resolve("target/test-classes"), true);
            Path cp = dir.resolve(CLASSPATH_FILE);
            if (Files.isRegularFile(cp)) {
                for (String entry : Files.readString(cp).trim().split(java.io.File.pathSeparator)) {
                    addLibrary(entry.isBlank() ? null : Path.of(entry));
                }
            }
            scanText(dir.resolve("pom.xml"));
        }
        if (project.isEmpty()) {
            throw new IllegalStateException(
                    "no compiled classes under " + root + "/*/target: run mvn -DskipTests package first");
        }
    }

    void loadClasses(String module, Path dir, boolean test) throws IOException {
        if (!Files.isDirectory(dir)) {
            return;
        }
        try (Stream<Path> files = Files.walk(dir)) {
            for (Path f : files.filter(Files::isRegularFile).sorted().toList()) {
                String n = f.getFileName().toString();
                if (n.endsWith(".class")) {
                    if (n.equals("module-info.class") || n.equals("package-info.class")) {
                        continue;
                    }
                    Type t = new Type(module, test, ClassFile.of().parse(Files.readAllBytes(f)));
                    project.putIfAbsent(t.name, t);
                } else {
                    scanText(f);
                }
            }
        }
    }

    /** Class names in a text file (resources, poms): reflection, services and Native Image configuration. */
    void scanText(Path f) throws IOException {
        if (!Files.isRegularFile(f) || Files.size(f) > 4_000_000) {
            return;
        }
        String text = new String(Files.readAllBytes(f), StandardCharsets.ISO_8859_1);
        Matcher m = DOTTED_NAME.matcher(text);
        while (m.find()) {
            reflective.add(m.group().replace('.', '/'));
        }
    }

    void addLibrary(Path entry) throws IOException {
        if (entry == null
                || !Files.exists(entry)
                || !Files.isDirectory(entry) && !entry.toString().endsWith(".jar")) {
            return;
        }
        if (Files.isDirectory(entry)) {
            try (Stream<Path> files = Files.walk(entry)) {
                files.filter(p -> p.toString().endsWith(".class"))
                        .forEach(p -> libraryEntries.putIfAbsent(
                                entry.relativize(p).toString().replace('\\', '/'), p));
            }
            return;
        }
        try (JarFile jar = new JarFile(entry.toFile())) {
            jar.stream()
                    .filter(e -> e.getName().endsWith(".class"))
                    .forEach(e -> libraryEntries.putIfAbsent(e.getName(), entry));
        }
    }

    /** A class that isn't the project's: the JDK's, a library's, or empty when it can't be read. */
    Optional<Type> externalType(String name) {
        return external.computeIfAbsent(name, n -> {
            String file = n + ".class";
            try {
                byte[] bytes = null;
                try (InputStream in = ClassLoader.getPlatformClassLoader().getResourceAsStream(file)) {
                    if (in != null) {
                        bytes = in.readAllBytes();
                    }
                }
                Path lib = libraryEntries.get(file);
                if (bytes == null && lib != null) {
                    if (Files.isDirectory(lib) || lib.toString().endsWith(".class")) {
                        bytes = Files.readAllBytes(lib);
                    } else {
                        try (JarFile jar = new JarFile(lib.toFile());
                                InputStream in = jar.getInputStream(jar.getEntry(file))) {
                            bytes = in.readAllBytes();
                        }
                    }
                }
                return bytes == null
                        ? Optional.empty()
                        : Optional.of(new Type(null, false, ClassFile.of().parse(bytes)));
            } catch (IOException | IllegalArgumentException e) {
                return Optional.empty();
            }
        });
    }

    /** Every supertype of {@code name}, nearest first; an unreadable one is named and not followed. */
    List<String> supertypes(String name) {
        List<String> out = new ArrayList<>();
        Deque<String> todo = new ArrayDeque<>();
        Set<String> seen = new HashSet<>();
        Type start = type(name);
        if (start == null) {
            return out;
        }
        todo.addAll(direct(start));
        while (!todo.isEmpty()) {
            String s = todo.removeFirst();
            if (!seen.add(s)) {
                continue;
            }
            out.add(s);
            Type t = type(s);
            if (t != null) {
                todo.addAll(direct(t));
            }
        }
        return out;
    }

    static List<String> direct(Type t) {
        List<String> out = new ArrayList<>();
        if (t.superName != null) {
            out.add(t.superName);
        }
        out.addAll(t.interfaces);
        return out;
    }

    Type type(String name) {
        Type t = project.get(name);
        return t != null ? t : externalType(name).orElse(null);
    }

    // ---------------------------------------------------------------- uses

    void analyse() {
        for (Type t : project.values()) {
            for (String s : direct(t)) {
                subtypes.computeIfAbsent(s, k -> new HashSet<>()).add(t.name);
            }
        }
        for (Type t : project.values()) {
            for (MethodModel m : t.model.methods()) {
                if (m.flags().has(AccessFlag.BRIDGE)) {
                    bridgeTarget(t, m).ifPresent(target -> bridgeTargets.put(key(t.name, m), target));
                }
            }
        }
        for (Type t : project.values()) {
            walk(t);
        }
        for (Type t : project.values()) {
            for (MethodModel m : t.model.methods()) {
                if (overridesOutside(t, m)) {
                    use(key(t.name, m), false);
                }
            }
        }
    }

    static String key(String owner, MethodModel m) {
        return owner + "." + m.methodName().stringValue() + m.methodType().stringValue();
    }

    static String key(String owner, String name, String descriptor) {
        return owner + "." + name + descriptor;
    }

    void use(String key, boolean fromTest) {
        if ((fromTest ? usedByTest : usedByMain).add(key)) {
            String target = bridgeTargets.get(key);
            if (target != null) {
                use(target, fromTest);
            }
        }
    }

    Optional<String> bridgeTarget(Type t, MethodModel bridge) {
        Optional<CodeModel> code = bridge.code();
        if (code.isEmpty()) {
            return Optional.empty();
        }
        for (var e : code.get()) {
            if (e instanceof InvokeInstruction i
                    && i.name().stringValue().equals(bridge.methodName().stringValue())
                    && !i.typeSymbol()
                            .descriptorString()
                            .equals(bridge.methodType().stringValue())) {
                return Optional.of(key(
                        i.owner().asInternalName(),
                        i.name().stringValue(),
                        i.type().stringValue()));
            }
        }
        return Optional.empty();
    }

    /** True if {@code m} overrides or implements a method of a class outside the project, or one that can't be read. */
    boolean overridesOutside(Type t, MethodModel m) {
        if (m.flags().has(AccessFlag.STATIC)
                || m.flags().has(AccessFlag.PRIVATE)
                || m.methodName().stringValue().startsWith("<")) {
            return false;
        }
        String sig = m.methodName().stringValue() + m.methodType().stringValue();
        for (String s : supertypes(t.name)) {
            if (project.containsKey(s)) {
                continue;
            }
            Optional<Type> e = externalType(s);
            if (e.isEmpty()) {
                return true;
            }
            MethodModel there = e.get().methods.get(sig);
            if (there != null
                    && !there.flags().has(AccessFlag.PRIVATE)
                    && !there.flags().has(AccessFlag.STATIC)) {
                return true;
            }
        }
        return false;
    }

    /** Records every class and member {@code t} refers to. */
    void walk(Type t) {
        Set<String> classes = new HashSet<>();
        boolean test = t.test;
        strings.clear();
        loadedClasses.clear();
        for (String s : direct(t)) {
            classes.add(s);
        }
        t.model
                .findAttribute(Attributes.signature())
                .ifPresent(s -> descriptorClasses(s.signature().stringValue(), classes));
        annotations(t.model.findAttribute(Attributes.runtimeVisibleAnnotations()), classes);
        annotations(t.model.findAttribute(Attributes.runtimeInvisibleAnnotations()), classes);
        t.model
                .findAttribute(Attributes.record())
                .ifPresent(r -> r.components()
                        .forEach(c -> descriptorClasses(c.descriptor().stringValue(), classes)));
        for (FieldModel f : t.model.fields()) {
            descriptorClasses(f.fieldType().stringValue(), classes);
            f.findAttribute(Attributes.signature())
                    .ifPresent(s -> descriptorClasses(s.signature().stringValue(), classes));
            annotations(f.findAttribute(Attributes.runtimeVisibleAnnotations()), classes);
            f.findAttribute(Attributes.constantValue()).ifPresent(c -> constant(c.constant(), classes, test));
        }
        for (MethodModel m : t.model.methods()) {
            String self = key(t.name, m);
            descriptorClasses(m.methodType().stringValue(), classes);
            m.findAttribute(Attributes.signature())
                    .ifPresent(s -> descriptorClasses(s.signature().stringValue(), classes));
            m.findAttribute(Attributes.exceptions())
                    .ifPresent(x -> x.exceptions().forEach(c -> classes.add(c.asInternalName())));
            annotations(m.findAttribute(Attributes.runtimeVisibleAnnotations()), classes);
            annotations(m.findAttribute(Attributes.runtimeInvisibleAnnotations()), classes);
            m.findAttribute(Attributes.runtimeVisibleParameterAnnotations())
                    .ifPresent(p -> parameterAnnotations(p, classes));
            m.findAttribute(Attributes.annotationDefault()).ifPresent(d -> annotationValue(d.defaultValue(), classes));
            Optional<CodeModel> code = m.code();
            if (code.isEmpty()) {
                continue;
            }
            for (var e : code.get()) {
                switch (e) {
                    case InvokeInstruction i -> {
                        classes.add(i.owner().asInternalName());
                        descriptorClasses(i.type().stringValue(), classes);
                        String k = key(
                                i.owner().asInternalName(),
                                i.name().stringValue(),
                                i.type().stringValue());
                        if (!k.equals(self)) {
                            method(
                                    i.owner().asInternalName(),
                                    i.name().stringValue(),
                                    i.type().stringValue(),
                                    test);
                        }
                    }
                    case FieldInstruction f -> {
                        classes.add(f.owner().asInternalName());
                        descriptorClasses(f.type().stringValue(), classes);
                        field(f.owner().asInternalName(), f.name().stringValue(), test);
                    }
                    case NewObjectInstruction n -> classes.add(n.className().asInternalName());
                    case NewReferenceArrayInstruction n ->
                        descriptorClasses("L" + n.componentType().asInternalName() + ";", classes);
                    case NewMultiArrayInstruction n ->
                        descriptorClasses(n.arrayType().asInternalName(), classes);
                    case TypeCheckInstruction c ->
                        descriptorClasses("L" + c.type().asInternalName() + ";", classes);
                    case ConstantInstruction.LoadConstantInstruction c -> constant(c.constantEntry(), classes, test);
                    case InvokeDynamicInstruction d -> {
                        descriptorClasses(d.typeSymbol().descriptorString(), classes);
                        constant(d.invokedynamic().bootstrap().bootstrapMethod(), classes, test);
                        d.invokedynamic().bootstrap().arguments().forEach(a -> constant(a, classes, test));
                    }
                    case ExceptionCatch c -> c.catchType().ifPresent(x -> classes.add(x.asInternalName()));
                    default -> {}
                }
            }
        }
        // A method looked up by name (MethodHandles.lookup().findVirtual(C.class, "name", ...)): a string constant that
        // names a method of a class this class loads as a constant.
        for (String c : loadedClasses) {
            Type target = project.get(c);
            if (target != null) {
                for (MethodModel m : target.model.methods()) {
                    if (strings.contains(m.methodName().stringValue())) {
                        use(key(c, m), test);
                    }
                }
            }
        }
        for (String c : classes) {
            // Strip array brackets and descriptors javac writes as class entries for arrays.
            String n = c.startsWith("[") ? arrayElement(c) : c;
            if (n != null && !n.equals(t.name) && !t.name.startsWith(n + "$")) {
                use(n, test);
            }
        }
    }

    static String arrayElement(String descriptor) {
        Matcher m = DESCRIPTOR_CLASS.matcher(descriptor);
        return m.find() ? m.group(1) : null;
    }

    void constant(Object entry, Set<String> classes, boolean test) {
        switch (entry) {
            case ClassEntry c -> {
                String n = c.asInternalName();
                classes.add(n.startsWith("[") ? arrayElement(n) : n);
                loadedClasses.add(n);
            }
            case MethodTypeEntry mt -> descriptorClasses(mt.descriptor().stringValue(), classes);
            case MethodHandleEntry h -> {
                MemberRefEntry r = h.reference();
                classes.add(r.owner().asInternalName());
                descriptorClasses(r.type().stringValue(), classes);
                if (r instanceof java.lang.classfile.constantpool.FieldRefEntry) {
                    field(r.owner().asInternalName(), r.name().stringValue(), test);
                } else {
                    method(
                            r.owner().asInternalName(),
                            r.name().stringValue(),
                            r.type().stringValue(),
                            test);
                }
            }
            case StringEntry s -> {
                strings.add(s.stringValue());
                Matcher m = DOTTED_NAME.matcher(s.stringValue());
                while (m.find()) {
                    String n = m.group().replace('.', '/');
                    reflective.add(n);
                }
            }
            case LoadableConstantEntry ignored -> {
                // numbers
            }
            default -> {}
        }
    }

    static void descriptorClasses(String descriptor, Set<String> out) {
        Matcher m = DESCRIPTOR_CLASS.matcher(descriptor);
        while (m.find()) {
            out.add(m.group(1));
        }
    }

    static void annotations(Optional<? extends java.lang.classfile.Attribute<?>> attribute, Set<String> out) {
        attribute.ifPresent(a -> {
            List<Annotation> list = switch (a) {
                case RuntimeVisibleAnnotationsAttribute v -> v.annotations();
                case java.lang.classfile.attribute.RuntimeInvisibleAnnotationsAttribute v -> v.annotations();
                default -> List.of();
            };
            list.forEach(an -> annotation(an, out));
        });
    }

    static void parameterAnnotations(RuntimeVisibleParameterAnnotationsAttribute p, Set<String> out) {
        p.parameterAnnotations().forEach(list -> list.forEach(an -> annotation(an, out)));
    }

    static void annotation(Annotation a, Set<String> out) {
        descriptorClasses(a.className().stringValue(), out);
        for (AnnotationElement e : a.elements()) {
            annotationValue(e.value(), out);
        }
    }

    static void annotationValue(AnnotationValue v, Set<String> out) {
        switch (v) {
            case AnnotationValue.OfClass c -> descriptorClasses(c.className().stringValue(), out);
            case AnnotationValue.OfEnum e -> descriptorClasses(e.className().stringValue(), out);
            case AnnotationValue.OfAnnotation a -> annotation(a.annotation(), out);
            case AnnotationValue.OfArray a -> a.values().forEach(x -> annotationValue(x, out));
            default -> {}
        }
    }

    /** A call to {@code owner.name(descriptor)}: resolves up to a declaring class and dispatches down to overrides. */
    void method(String owner, String name, String descriptor, boolean test) {
        String sig = name + descriptor;
        Set<String> targets = new LinkedHashSet<>();
        targets.add(owner);
        targets.addAll(supertypes(owner));
        Deque<String> down = new ArrayDeque<>(List.of(owner));
        while (!down.isEmpty()) {
            for (String s : subtypes.getOrDefault(down.removeFirst(), Set.of())) {
                if (targets.add(s)) {
                    down.add(s);
                }
            }
        }
        for (String c : targets) {
            Type t = project.get(c);
            if (t != null && t.methods.containsKey(sig)) {
                use(key(c, name, descriptor), test);
            }
        }
    }

    void field(String owner, String name, boolean test) {
        List<String> up = new ArrayList<>(List.of(owner));
        up.addAll(supertypes(owner));
        for (String c : up) {
            Type t = project.get(c);
            if (t != null && t.fields.containsKey(name)) {
                use(c + "." + name, test);
                return;
            }
        }
    }

    // ---------------------------------------------------------------- findings

    List<Finding> findings() {
        List<Finding> out = new ArrayList<>();
        for (Type t : project.values()) {
            if (t.test || skippedClass(t)) {
                continue;
            }
            if (reflected(t.name) || annotatedClass(t)) {
                continue;
            }
            Kind classKind = kind(t.name);
            if (classKind != null && !hasMain(t)) {
                out.add(new Finding(t.module, display(t.name), classKind));
                continue;
            }
            for (MethodModel m : t.model.methods()) {
                if (skippedMethod(t, m)) {
                    continue;
                }
                Kind k = kind(key(t.name, m));
                if (k != null) {
                    out.add(new Finding(
                            t.module,
                            display(t.name) + "#" + m.methodName().stringValue()
                                    + params(m.methodType().stringValue()),
                            k));
                }
            }
            for (FieldModel f : t.model.fields()) {
                if (skippedField(t, f)) {
                    continue;
                }
                Kind k = kind(t.name + "." + f.fieldName().stringValue());
                if (k != null) {
                    out.add(new Finding(
                            t.module, display(t.name) + "#" + f.fieldName().stringValue(), k));
                }
            }
        }
        out.sort((a, b) -> a.key().compareTo(b.key()));
        return out;
    }

    Kind kind(String key) {
        if (usedByMain.contains(key)) {
            return null;
        }
        return usedByTest.contains(key) ? Kind.TEST_ONLY : Kind.UNUSED;
    }

    /** True if the class or one that encloses it is named outside the class files. */
    boolean reflected(String name) {
        for (String n = name; ; n = n.substring(0, n.lastIndexOf('$'))) {
            if (reflective.contains(n)) {
                return true;
            }
            if (n.lastIndexOf('$') < 0) {
                return false;
            }
        }
    }

    static boolean skippedClass(Type t) {
        String simple = t.name.substring(t.name.lastIndexOf('/') + 1);
        return t.model.flags().has(AccessFlag.SYNTHETIC)
                || ANONYMOUS.matcher(simple).find();
    }

    /** A class with a runtime annotation from outside the JDK (a Native Image substitution, say) is read by a tool. */
    static boolean annotatedClass(Type t) {
        return t.model
                .findAttribute(Attributes.runtimeVisibleAnnotations())
                .map(a -> a.annotations().stream()
                        .anyMatch(an -> !an.className().stringValue().startsWith("Ljava/")))
                .orElse(false);
    }

    static boolean hasMain(Type t) {
        MethodModel m = t.methods.get("main([Ljava/lang/String;)V");
        return m != null && m.flags().has(AccessFlag.STATIC) || t.methods.containsKey("main()V");
    }

    static boolean annotated(java.lang.classfile.AttributedElement e) {
        return e.findAttribute(Attributes.runtimeVisibleAnnotations())
                .map(a -> !a.annotations().isEmpty())
                .orElse(false);
    }

    boolean skippedMethod(Type t, MethodModel m) {
        String name = m.methodName().stringValue();
        String desc = m.methodType().stringValue();
        if (m.flags().has(AccessFlag.SYNTHETIC)
                || m.flags().has(AccessFlag.BRIDGE)
                || name.equals("<clinit>")
                || annotated(m)) {
            return true;
        }
        if (name.equals("main") && (desc.equals("([Ljava/lang/String;)V") || desc.equals("()V"))) {
            return true;
        }
        if (name.equals("<init>")
                && (desc.equals("()V") || m.flags().has(AccessFlag.PRIVATE) || isEnum(t) || canonical(t, desc))) {
            return true;
        }
        if (isEnum(t) && (name.equals("values") || name.equals("valueOf"))) {
            return true;
        }
        if (SERIALIZATION.contains(name) || t.model.flags().has(AccessFlag.ANNOTATION)) {
            return true;
        }
        if (isRecord(t) && desc.startsWith("()") && t.fields.containsKey(name)) {
            return true; // a record component's accessor
        }
        return false;
    }

    static boolean isEnum(Type t) {
        return t.model.flags().has(AccessFlag.ENUM);
    }

    static boolean isRecord(Type t) {
        return "java/lang/Record".equals(t.superName);
    }

    static boolean canonical(Type t, String desc) {
        return t.model
                .findAttribute(Attributes.record())
                .map(r -> {
                    StringBuilder b = new StringBuilder("(");
                    r.components().forEach(c -> b.append(c.descriptor().stringValue()));
                    return desc.equals(b.append(")V").toString());
                })
                .orElse(false);
    }

    static boolean skippedField(Type t, FieldModel f) {
        String name = f.fieldName().stringValue();
        if (f.flags().has(AccessFlag.SYNTHETIC)
                || f.flags().has(AccessFlag.ENUM)
                || name.equals("serialVersionUID")
                || annotated(f)) {
            return true;
        }
        if (isRecord(t) && !f.flags().has(AccessFlag.STATIC)) {
            return true;
        }
        // javac copies a constant into every class that reads it, so no reference is left to see.
        return f.flags().has(AccessFlag.STATIC)
                && f.flags().has(AccessFlag.FINAL)
                && f.findAttribute(Attributes.constantValue()).isPresent();
    }

    static String display(String internal) {
        return internal.replace('/', '.');
    }

    /** {@code (Ljava/lang/String;I[J)V} as {@code (String,int,long[])}. */
    static String params(String descriptor) {
        List<String> out = new ArrayList<>();
        int i = 1;
        while (descriptor.charAt(i) != ')') {
            int dims = 0;
            while (descriptor.charAt(i) == '[') {
                dims++;
                i++;
            }
            String t;
            char c = descriptor.charAt(i);
            if (c == 'L') {
                int end = descriptor.indexOf(';', i);
                String n = descriptor.substring(i + 1, end);
                t = n.substring(n.lastIndexOf('/') + 1);
                t = t.substring(t.lastIndexOf('$') + 1);
                i = end + 1;
            } else {
                t = switch (c) {
                    case 'Z' -> "boolean";
                    case 'B' -> "byte";
                    case 'C' -> "char";
                    case 'S' -> "short";
                    case 'I' -> "int";
                    case 'J' -> "long";
                    case 'F' -> "float";
                    case 'D' -> "double";
                    default -> throw new IllegalArgumentException(descriptor);
                };
                i++;
            }
            out.add(t + "[]".repeat(dims));
        }
        return "(" + String.join(",", out) + ")";
    }

    // ---------------------------------------------------------------- the allowlist

    /** The allowlist's keys and reasons; a line is {@code KEY  # reason}, and the reason is required. */
    static Map<String, String> allowlist(Path file, List<String> problems) throws IOException {
        Map<String, String> out = new TreeMap<>();
        if (!Files.isRegularFile(file)) {
            return out;
        }
        int n = 0;
        for (String line : Files.readAllLines(file)) {
            n++;
            String s = line.strip();
            if (s.isEmpty() || s.startsWith("#")) {
                continue;
            }
            int hash = s.indexOf(" #");
            String key = hash < 0 ? s : s.substring(0, hash).strip();
            String reason = hash < 0 ? "" : s.substring(hash + 2).strip();
            if (reason.isEmpty()) {
                problems.add(file.getFileName() + ":" + n + ": " + key + " has no reason (KEY  # why it stays)");
            }
            if (out.put(key, reason) != null) {
                problems.add(file.getFileName() + ":" + n + ": " + key + " is listed twice");
            }
        }
        return out;
    }

    /**
     * Problems: unused findings the allowlist doesn't name, and entries it names that aren't found. Code used only by tests
     * is a report, not a gate: test hooks are a design choice here, and the report names them.
     */
    static List<String> compare(List<Finding> findings, Map<String, String> allow, List<String> problems) {
        List<String> out = new ArrayList<>(problems);
        Set<String> found = new TreeSet<>();
        for (Finding f : findings) {
            if (f.kind() != Kind.UNUSED) {
                continue;
            }
            found.add(f.key());
            if (!allow.containsKey(f.key())) {
                out.add("new: " + f.line() + ": remove it, or list it in " + ALLOWLIST + " with the reason it stays");
            }
        }
        for (String k : allow.keySet()) {
            if (!found.contains(k)) {
                out.add("stale: " + k + " is listed in " + ALLOWLIST + " but is used now or gone: remove its line");
            }
        }
        return out;
    }

    static List<Finding> run(Path root) throws IOException {
        UnusedCode u = new UnusedCode(root);
        u.load();
        u.analyse();
        return u.findings();
    }

    public static void main(String[] args) throws IOException {
        boolean list = args.length > 0 && args[0].equals("--list");
        int first = list ? 1 : 0;
        if (args.length > first + 1) {
            System.err.println("usage: java scripts/UnusedCode.java [--list] [ROOT]");
            System.exit(2);
        }
        Path root = Path.of(args.length > first ? args[first] : ".")
                .toAbsolutePath()
                .normalize();
        List<Finding> findings = run(root);
        if (list) {
            findings.forEach(f -> System.out.println(f.line()));
            System.out.println(findings.size() + " findings");
            return;
        }
        List<String> problems = new ArrayList<>();
        Map<String, String> allow = allowlist(root.resolve(ALLOWLIST), problems);
        List<String> out = compare(findings, allow, problems);
        boolean ci = "true".equals(System.getenv("GITHUB_ACTIONS"));
        out.forEach(p -> System.err.println((ci ? "::error::" : "unused-code: ") + p));
        List<Finding> testOnly =
                findings.stream().filter(f -> f.kind() == Kind.TEST_ONLY).toList();
        String summary = System.getenv("GITHUB_STEP_SUMMARY");
        if (summary != null && !summary.isBlank()) {
            StringBuilder b = new StringBuilder("### Unused code\n\n")
                    .append(out.isEmpty() ? "No new unused code." : out.size() + " problems.")
                    .append("\n\n<details><summary>")
                    .append(testOnly.size())
                    .append(" members used only by tests (a report)</summary>\n\n");
            testOnly.forEach(f -> b.append("- `").append(f.key()).append("`\n"));
            Files.writeString(
                    Path.of(summary),
                    b.append("\n</details>\n").toString(),
                    java.nio.file.StandardOpenOption.CREATE,
                    java.nio.file.StandardOpenOption.APPEND);
        }
        if (!out.isEmpty()) {
            System.exit(1);
        }
        long listed = findings.size() - testOnly.size();
        System.out.println("unused-code: " + listed + " unused, all in " + ALLOWLIST + "; " + testOnly.size()
                + " used only by tests (a report: --list names them)");
    }
}
