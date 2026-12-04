import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { Card, List, Divider, Switch } from 'react-native-paper';
import { Ionicons } from '@expo/vector-icons';

const NotificationsSettingsScreen: React.FC = () => {
  return (
    <ScrollView style={styles.container}>
      {/* Notifications */}
      <Card style={styles.card}>
        <Card.Title
          title="Notification Settings"
          left={(props) => <Ionicons {...props} name="notifications-outline" size={24} />}
        />
        <Card.Content>
          <List.Item
            title="Push Notifications"
            description="Receive push notifications for new work orders"
            left={(props) => <Ionicons {...props} name="notifications" size={20} />}
            right={(props) => <Switch {...props} value={true} />}
          />
          <Divider />
          <List.Item
            title="Email Notifications"
            description="Receive email updates"
            left={(props) => <Ionicons {...props} name="mail" size={20} />}
            right={(props) => <Switch {...props} value={false} />}
          />
          <Divider />
          <List.Item
            title="SMS Notifications"
            description="Receive SMS alerts"
            left={(props) => <Ionicons {...props} name="call" size={20} />}
            right={(props) => <Switch {...props} value={false} />}
          />
        </Card.Content>
      </Card>

      <Text style={styles.hint}>Notifications settings placeholder screen — replace with real settings UI.</Text>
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

export default NotificationsSettingsScreen;
