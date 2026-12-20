import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { C } from "./theme";

/** Android-style settings building blocks: rounded groups of rows, rose category headers, switches on the right. */
export const ROSE = "#ff8fa3";

export function Category({ children }: { children: string }) {
  return <Text style={p.cat}>{children}</Text>;
}

export function Group({ children }: { children: React.ReactNode }) {
  const kids = (Array.isArray(children) ? children : [children]).flat().filter(Boolean) as React.ReactElement[];
  return <View style={p.group}>{kids.map((k, i) => <View key={i}>{i > 0 && <View style={p.div} />}{k}</View>)}</View>;
}

type RowProps = { icon?: string; color?: string; title: string; summary?: string; onPress?: () => void; right?: React.ReactNode; danger?: boolean; disabled?: boolean };
export function Row({ icon, color = C.text2, title, summary, onPress, right, danger, disabled }: RowProps) {
  return (
    <Pressable disabled={disabled || !onPress} onPress={onPress} android_ripple={{ color: "#ffffff14" }}
      style={({ pressed }) => [p.row, pressed && { backgroundColor: "#ffffff0d" }, disabled && { opacity: 0.45 }]}>
      {!!icon && <View style={[p.ico, { backgroundColor: color + "33" }]}><Ionicons name={icon as any} size={21} color={color} /></View>}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[p.t, danger && { color: C.bad }]} numberOfLines={1}>{title}</Text>
        {!!summary && <Text style={p.s} numberOfLines={2}>{summary}</Text>}
      </View>
      {right}
    </Pressable>
  );
}

export function SwitchRow({ title, summary, value, onChange, disabled, icon, color }: { title: string; summary?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; icon?: string; color?: string }) {
  return <Row icon={icon} color={color} title={title} summary={summary} disabled={disabled} onPress={() => onChange(!value)}
    right={<Switch value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: C.accent, false: C.panel3 }} thumbColor="#fff" />} />;
}

export function Chips({ items, on, onToggle }: { items: [string, string][]; on: (v: string) => boolean; onToggle: (v: string) => void }) {
  return (
    <View style={p.chips}>
      {items.map(([v, l]) => (
        <Pressable key={v} onPress={() => onToggle(v)} style={[p.chip, on(v) && p.chipOn]}>
          {on(v) && <Ionicons name="checkmark" size={15} color="#ffd9de" />}
          <Text style={[p.chipT, on(v) && { color: "#ffd9de" }]}>{l}</Text>
        </Pressable>))}
    </View>
  );
}

export function Note({ children }: { children: React.ReactNode }) {
  return <Text style={p.note}>{children}</Text>;
}

/** Android list-preference dialog: pick one, it closes at once. */
export function ChoiceDialog<T extends string | number>({ visible, title, message, options, value, onPick, onClose }:
  { visible: boolean; title: string; message?: string; options: [T, string][]; value: T; onPick: (v: T) => void; onClose: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={p.scrim} onPress={onClose}>
        <Pressable style={p.dlg} onPress={() => {}}>
          <Text style={p.dlgT}>{title}</Text>
          {!!message && <Text style={p.dlgM}>{message}</Text>}
          {options.map(([v, l]) => (
            <Pressable key={String(v)} style={({ pressed }) => [p.radio, pressed && { backgroundColor: "#ffffff0d" }]} onPress={() => { onPick(v); onClose(); }}>
              <View style={[p.rb, v === value && p.rbOn]}>{v === value && <View style={p.rbDot} />}</View>
              <Text style={p.radioT}>{l}</Text>
            </Pressable>))}
          <View style={p.btns}><Pressable onPress={onClose} style={p.btn}><Text style={p.btnT}>Cancel</Text></Pressable></View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Android edit-text dialog. */
export function TextDialog({ visible, title, message, value, placeholder, onSave, onClose, keyboardType }:
  { visible: boolean; title: string; message?: string; value: string; placeholder?: string; onSave: (v: string) => void; onClose: () => void; keyboardType?: "default" | "numbers-and-punctuation" }) {
  const [v, setV] = useState(value);
  useEffect(() => { if (visible) setV(value); }, [visible, value]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={p.scrim} onPress={onClose}>
        <Pressable style={p.dlg} onPress={() => {}}>
          <Text style={p.dlgT}>{title}</Text>
          {!!message && <Text style={p.dlgM}>{message}</Text>}
          <TextInput style={p.field} value={v} onChangeText={setV} placeholder={placeholder} placeholderTextColor={C.muted} autoFocus keyboardType={keyboardType} selectionColor={C.accent} />
          <View style={p.btns}>
            <Pressable onPress={onClose} style={p.btn}><Text style={p.btnT}>Cancel</Text></Pressable>
            <Pressable onPress={() => { onSave(v.trim()); onClose(); }} style={p.btn}><Text style={p.btnT}>OK</Text></Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export const p = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: "#0000008c", alignItems: "center", justifyContent: "center", padding: 24 },
  dlg: { width: "100%", maxWidth: 380, backgroundColor: "#2a2628", borderRadius: 28, paddingTop: 24, paddingBottom: 12 },
  dlgT: { color: C.text, fontSize: 24, marginHorizontal: 24, marginBottom: 8 },
  dlgM: { color: C.text2, fontSize: 14, lineHeight: 20, marginHorizontal: 24, marginBottom: 12 },
  radio: { flexDirection: "row", alignItems: "center", gap: 18, minHeight: 52, paddingHorizontal: 24 },
  rb: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: "#a59ca0", alignItems: "center", justifyContent: "center" },
  rbOn: { borderColor: C.accent }, rbDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.accent },
  radioT: { color: C.text, fontSize: 16 },
  field: { marginHorizontal: 24, height: 56, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: "#ffffff0f", borderBottomWidth: 2, borderBottomColor: C.accent, paddingHorizontal: 16, color: C.text, fontSize: 16 },
  btns: { flexDirection: "row", justifyContent: "flex-end", gap: 4, paddingHorizontal: 16, paddingTop: 14 },
  btn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20 },
  btnT: { color: ROSE, fontSize: 15, fontWeight: "500" },
  cat: { color: ROSE, fontSize: 14, fontWeight: "500", marginTop: 22, marginBottom: 8, marginHorizontal: 32 },
  group: { backgroundColor: C.panel, borderRadius: 24, marginHorizontal: 16, overflow: "hidden" },
  div: { height: StyleSheet.hairlineWidth, backgroundColor: "#ffffff1a", marginLeft: 74 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 72, paddingVertical: 12, paddingHorizontal: 18 },
  ico: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  t: { color: C.text, fontSize: 16.5 },
  s: { color: C.muted, fontSize: 14, marginTop: 2, lineHeight: 19 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 18, paddingBottom: 16, paddingTop: 2 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, height: 34, borderRadius: 8, borderWidth: 1, borderColor: "#5a5a60" },
  chipOn: { backgroundColor: "#4a1f28", borderColor: "#4a1f28" },
  chipT: { color: C.text2, fontSize: 13.5, fontWeight: "500" },
  note: { color: C.muted, fontSize: 13.5, lineHeight: 19, marginHorizontal: 32, marginTop: 10 },
});
