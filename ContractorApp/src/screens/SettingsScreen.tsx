import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { Card, List, Divider } from 'react-native-paper';
import { Ionicons } from '@expo/vector-icons';

const SettingsScreen: React.FC = () => {
  return (
    <ScrollView style={styles.container}>
      {/* Profile */}
      <Card style={styles.card}>
        <Card.Title
          title="Profile"
          left={(props) => <Ionicons {...props} name="person-outline" size={24} />}
        />
        <Card.Content>
          <List.Item title="Edit Profile" left={(props) => <Ionicons {...props} name="create-outline" size={20} />} />
          <Divider />
          <List.Item title="Change Password" left={(props) => <Ionicons {...props} name="lock-closed-outline" size={20} />} />
        </Card.Content>
      </Card>

      {/* App */}
      <Card style={styles.card}>
        <Card.Title title="App" left={(props) => <Ionicons {...props} name="cube-outline" size={24} />} />
        <Card.Content>
          <List.Item title="Language" left={(props) => <Ionicons {...props} name="globe-outline" size={20} />} />
          <Divider />
          <List.Item title="Theme" left={(props) => <Ionicons {...props} name="moon-outline" size={20} />} />
        </Card.Content>
      </Card>

      <Text style={styles.hint}>Settings placeholder screen — replace with real settings UI.</Text>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
    padding: 16,
  },
  card: {
    marginBottom: 16,
    elevation: 2,
  },
  hint: {
    marginTop: 24,
    fontSize: 14,
    color: '#999',
    textAlign: 'center',
  },
});

export default SettingsScreen;
